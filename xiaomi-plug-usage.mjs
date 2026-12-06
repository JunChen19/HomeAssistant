const minute = 60_000
const maximumPowerGap = 30 * minute

function calendarBoundaries(now, timeZone) {
  let format
  const options = { year: 'numeric', month: 'numeric', day: 'numeric' }
  try {
    format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone })
  } catch {
    format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'Asia/Shanghai' })
  }
  const parts = time => Object.fromEntries(format.formatToParts(time)
    .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]))
  const { year, month, day } = parts(now)
  const dayMilliseconds = 24 * 60 * minute
  const midnight = (month, day) => {
    const target = Date.UTC(year, month - 1, day)
    let low = target - dayMilliseconds
    let high = target + dayMilliseconds
    // Find the first instant of the local date, including zones that skip midnight.
    while (high - low > 1) {
      const probe = Math.floor((low + high) / 2)
      const wall = parts(probe)
      if (Date.UTC(wall.year, wall.month - 1, wall.day) < target) low = probe
      else high = probe
    }
    return high
  }
  return {
    today: midnight(month, day), yesterday: midnight(month, day - 1),
    month: midnight(month, 1), last30Days: midnight(month, day - 29),
  }
}

function timestamp(value) {
  return typeof value === 'number' ? value : Date.parse(value)
}

function numeric(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function watts(value, unit) {
  const number = numeric(value)
  if (number === null || number < 0) return null
  if (unit === 'W') return number
  if (unit === 'kW') return number * 1000
  if (unit === 'mW') return number / 1000
  return null
}

function historyRows(response, entityId) {
  const rows = Array.isArray(response)
    ? response.find(series => series?.[0]?.entity_id === entityId)
    : response?.[entityId]
  return Array.isArray(rows) ? rows : []
}

function points(rows, readValue) {
  return rows.map(row => ({
    time: timestamp(row.last_updated ?? row.last_changed),
    value: readValue(row),
  })).filter(point => Number.isFinite(point.time)).sort((a, b) => a.time - b.time)
}

function historyBaseline(series, start) {
  let index = 0
  while (index < series.length && series[index].time <= start) index++
  return index
}

function switchTransitions(series, start, end) {
  const first = historyBaseline(series, start - 1)
  let previous = series[first - 1]?.value ?? null
  // A state carried across midnight is the day's baseline, not an operation.
  if (!first && series[0]?.time !== start) return null
  let observed = previous !== null
  let transitions = 0
  for (let i = first; i < series.length && series[i].time <= end; i++) {
    const { value } = series[i]
    if (previous !== null && value !== null && previous !== value) transitions++
    if (value !== null) observed = true
    previous = value
  }
  return observed ? transitions : null
}

function estimateEnergy(series, start, end) {
  const first = historyBaseline(series, start)
  let previous = series[first - 1]
  if (!previous || previous.value === null) return null
  let cursor = start
  let wattMilliseconds = 0
  for (let i = first; i < series.length && series[i].time <= end; i++) {
    const next = series[i]
    if (next.time - previous.time > maximumPowerGap) return null
    wattMilliseconds += (next.time - cursor) * previous.value
    if (next.time === end) return wattMilliseconds / 3_600_000_000
    if (next.value === null) return null
    previous = next
    cursor = next.time
  }
  if (end - previous.time > maximumPowerGap) return null
  return (wattMilliseconds + (end - cursor) * previous.value) / 3_600_000_000
}

function measuredEnergy(samples, start, end, live) {
  const baseline = samples.findIndex(sample => sample.end === start)
  if (baseline < 0) return null
  const first = samples[baseline]
  if (first.sum === null) return null
  let previous = first
  for (let i = baseline + 1; i < samples.length && samples[i].end <= end; i++) {
    const sample = samples[i]
    if (sample.start !== previous.end || sample.sum === null || sample.sum < previous.sum) return null
    previous = sample
  }
  if (previous === first || (live ? end - previous.end > 60 * minute : previous.end !== end)) return null
  return { value: previous.sum - first.sum, asOf: previous.end }
}

async function optionalRead(read, query) {
  try {
    return await read?.(query)
  } catch {
    return null
  }
}

const iso = time => new Date(time).toISOString()

export async function getXiaomiPlugUsage({
  entities = {}, model, timeZone = 'Asia/Shanghai', now = Date.now(), getHistory, getStatistics,
}) {
  const end = Number(new Date(now))
  const { today, yesterday, month, last30Days } = calendarBoundaries(end, timeZone || 'Asia/Shanghai')
  const ranges = {
    today: [today, end], yesterday: [yesterday, today],
    month: [month, end], last30Days: [last30Days, end],
  }
  const earliest = Math.min(month, last30Days)
  const { power, energy, switch: mainSwitch } = entities
  const energyUnit = energy?.attributes?.unit_of_measurement
  const canMeasure = energy?.entity_id && String(model).toLowerCase() !== 'cuco.plug.v3'
    && ['kWh', 'Wh'].includes(energyUnit)
  const [recorder, switchHistory] = await Promise.all([
    canMeasure && optionalRead(getStatistics, {
      statisticId: energy.entity_id, start: iso(earliest - 60 * minute), end: iso(end),
    }),
    mainSwitch?.entity_id && optionalRead(getHistory, {
      entityIds: [mainSwitch.entity_id], start: iso(today - minute), end: iso(end),
    }),
  ])
  const samples = (Array.isArray(recorder) ? recorder : []).map(sample => ({
    start: timestamp(sample.start), end: timestamp(sample.end), sum: numeric(sample.sum),
  })).filter(sample => sample.start < sample.end).sort((a, b) => a.end - b.end)
  const measured = Object.fromEntries(Object.entries(ranges).map(([name, [start, finish]]) =>
    [name, measuredEnergy(samples, start, finish, name !== 'yesterday')]))
  const missingRanges = Object.keys(ranges).filter(name => !measured[name])
  const powerUnit = power?.attributes?.unit_of_measurement
  let powerPoints = []
  if (power?.entity_id && watts(0, powerUnit) !== null && missingRanges.length) {
    const history = await optionalRead(getHistory, {
      entityIds: [power.entity_id],
      start: iso(Math.min(...missingRanges.map(name => ranges[name][0])) - maximumPowerGap),
      end: iso(Math.max(...missingRanges.map(name => ranges[name][1]))),
    })
    powerPoints = points(historyRows(history, power.entity_id),
      row => watts(row.state, row.attributes?.unit_of_measurement ?? powerUnit))
  }
  const switchPoints = points(historyRows(switchHistory, mainSwitch?.entity_id),
    row => ['on', 'off'].includes(row.state) ? row.state : null)
  const result = {
    currentPowerW: watts(power?.state, powerUnit),
    todaySwitchTransitions: switchTransitions(switchPoints, today, end),
    energySources: {},
    energyAsOf: {},
  }
  for (const [name, [start, finish]] of Object.entries(ranges)) {
    const sample = measured[name]
    const value = sample ? sample.value : estimateEnergy(powerPoints, start, finish)
    result[name + 'EnergyKWh'] = value
    result.energySources[name] = sample ? 'measured' : value === null ? null : 'estimated'
    result.energyAsOf[name] = value === null ? null : iso(sample?.asOf ?? finish)
  }
  return result
}

export function getXiaomiPlugRecorderStatistics({ url, token, supervisor, statisticId, start, end }) {
  if (!url || !token || !statisticId) return Promise.resolve(null)
  const base = url.replace(/\/+$/, '')
  const uri = new URL(base + (supervisor ? '/websocket' : '/api/websocket'))
  uri.protocol = uri.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(uri)
  return new Promise(resolve => {
    let finished = false
    const timeout = setTimeout(() => finish(null), 6_000)
    function finish(samples) {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      socket.close()
      resolve(samples)
    }
    function send(message) {
      socket.send(JSON.stringify(message))
    }
    socket.addEventListener('error', () => finish(null))
    socket.addEventListener('close', () => finish(null))
    socket.addEventListener('message', event => {
      if (finished) return
      try {
        const message = JSON.parse(event.data)
        if (message.type === 'auth_required') {
          send({ type: 'auth', access_token: token })
        } else if (message.type === 'auth_invalid') {
          finish(null)
        } else if (message.type === 'auth_ok') {
          send({ id: 1, type: 'recorder/list_statistic_ids', statistic_type: 'sum' })
        } else if (message.type === 'result' && message.id === 1) {
          const metadata = message.success && message.result.find(row => row.statistic_id === statisticId)
          const unit = metadata?.statistics_unit_of_measurement ?? metadata?.unit_of_measurement
          if (!metadata?.has_sum || !['Wh', 'kWh'].includes(unit)) {
            finish(null)
            return
          }
          send({
            id: 2, type: 'recorder/statistics_during_period',
            statistic_ids: [statisticId], start_time: start, end_time: end,
            period: 'hour', units: { energy: 'kWh' }, types: ['sum'],
          })
        } else if (message.type === 'result' && message.id === 2) {
          const samples = message.success && message.result?.[statisticId]
          finish(Array.isArray(samples) ? samples : null)
        }
      } catch {
        finish(null)
      }
    })
  })
}
