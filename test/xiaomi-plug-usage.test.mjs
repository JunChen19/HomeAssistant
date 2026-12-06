import test from 'node:test'
import assert from 'node:assert/strict'
import { getXiaomiPlugUsage, getXiaomiPlugRecorderStatistics } from '../xiaomi-plug-usage.mjs'

const hour = 3_600_000
const power = { entity_id: 'sensor.plug_power', state: '0.120', attributes: { unit_of_measurement: 'kW' } }
const energy = { entity_id: 'sensor.plug_energy', state: '0', attributes: { unit_of_measurement: 'kWh' } }
const mainSwitch = { entity_id: 'switch.plug' }
const time = value => new Date(value).toISOString()
const row = (entity, value, at) => ({ entity_id: entity.entity_id, state: value, last_updated: time(at) })

function samples(start, end) {
  const values = []
  for (let cursor = Number(new Date(start)); cursor + hour <= Number(new Date(end)); cursor += hour) {
    values.push({ start: cursor, end: cursor + hour, sum: values.length })
  }
  return values
}

test('Recorder deltas follow local month and rolling calendar boundaries', async () => {
  const usage = await getXiaomiPlugUsage({
    entities: { power, energy },
    now: '2026-03-01T04:30:00Z',
    getStatistics: ({ start, end }) => {
      assert.equal(start, '2026-01-30T15:00:00.000Z')
      return samples(start, end)
    },
    getHistory: () => assert.fail('Covered Recorder ranges need no power history'),
  })
  assert.equal(usage.currentPowerW, 120)
  assert.equal(usage.todayEnergyKWh, 12)
  assert.equal(usage.yesterdayEnergyKWh, 24)
  assert.equal(usage.monthEnergyKWh, 12)
  assert.equal(usage.last30DaysEnergyKWh, 29 * 24 + 12)
  assert.equal(usage.energySources.today, 'measured')
  assert.equal(usage.energyAsOf.today, '2026-03-01T04:00:00.000Z')
})

test('DST spring-forward day has 23 hours and missing Recorder buckets invalidate only affected ranges', async () => {
  const usage = await getXiaomiPlugUsage({
    entities: { energy },
    now: '2026-03-09T14:00:00Z',
    timeZone: 'America/New_York',
    getStatistics: ({ start, end }) => samples(start, end)
      .filter(sample => time(sample.start) !== '2026-03-04T07:00:00.000Z'),
  })
  assert.equal(usage.todayEnergyKWh, 10)
  assert.equal(usage.yesterdayEnergyKWh, 23)
  assert.equal(usage.monthEnergyKWh, null)
  assert.equal(usage.last30DaysEnergyKWh, null)
})

test('constant cuco.plug.v3 energy is ignored, and recent bounded power and valid switch transitions are used', async () => {
  const today = Date.parse('2026-02-28T16:00:00Z')
  let recorderCalls = 0
  const usage = await getXiaomiPlugUsage({
    entities: { power, energy, switch: mainSwitch },
    model: 'cuco.plug.v3',
    now: today + hour,
    getStatistics: () => { recorderCalls++ },
    getHistory: ({ entityIds }) => entityIds.includes(power.entity_id)
      ? [[row(power, '0.12', today), row(power, '0.06', today + hour / 2), row(power, '0.06', today + hour)]]
      : [[
          row(mainSwitch, 'off', today - 1000), row(mainSwitch, 'on', today),
          row(mainSwitch, 'unavailable', today + 1000), row(mainSwitch, 'off', today + 2000),
          row(mainSwitch, 'off', today + 3000), row(mainSwitch, 'on', today + 4000),
        ]],
  })
  assert.equal(recorderCalls, 0)
  assert.equal(usage.todayEnergyKWh, 0.09)
  assert.equal(usage.monthEnergyKWh, 0.09)
  assert.equal(usage.yesterdayEnergyKWh, null)
  assert.equal(usage.last30DaysEnergyKWh, null)
  assert.equal(usage.todaySwitchTransitions, 2)
  assert.equal(usage.energySources.today, 'estimated')
})

test('unavailable power, stale samples, missing switch baseline and Recorder failures remain unknown', async () => {
  const today = Date.parse('2026-02-28T16:00:00Z')
  for (const history of [
    [row(power, '0.12', today), row(power, '0.12', today + hour)],
    [row(power, '0.12', today), row(power, 'unavailable', today + hour / 4), row(power, '0.12', today + hour / 2)],
  ]) {
    const usage = await getXiaomiPlugUsage({
      entities: { power: { ...power, state: 'unavailable' }, energy, switch: mainSwitch },
      now: today + hour,
      getStatistics: () => { throw Error('Recorder unavailable') },
      getHistory: ({ entityIds }) => entityIds.includes(power.entity_id)
        ? [history]
        : [[row(mainSwitch, 'on', today + 2000)]],
    })
    assert.equal(usage.currentPowerW, null)
    assert.equal(usage.todayEnergyKWh, null)
    assert.equal(usage.todaySwitchTransitions, null)
    assert.equal(usage.energySources.today, null)
  }
})

test('Recorder authenticates over the Supervisor WebSocket and requests kWh hourly sums', async t => {
  const sent = []
  const result = [{ start: 0, end: hour, sum: 0.12 }]
  class RecorderSocket extends EventTarget {
    constructor(url) {
      super()
      assert.equal(url.href, 'ws://supervisor/core/websocket')
      queueMicrotask(() => this.receive({ type: 'auth_required' }))
    }

    receive(message) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
    }

    send(payload) {
      const message = JSON.parse(payload)
      sent.push(message)
      queueMicrotask(() => {
        if (message.type === 'auth') this.receive({ type: 'auth_ok' })
        if (message.id === 1) this.receive({ type: 'result', id: 1, success: true, result: [
          { statistic_id: energy.entity_id, has_sum: true, statistics_unit_of_measurement: 'Wh' },
        ] })
        if (message.id === 2) this.receive({ type: 'result', id: 2, success: true, result: { [energy.entity_id]: result } })
      })
    }

    close() {}
  }
  const original = globalThis.WebSocket
  globalThis.WebSocket = RecorderSocket
  t.after(() => { globalThis.WebSocket = original })
  assert.deepEqual(await getXiaomiPlugRecorderStatistics({
    url: 'http://supervisor/core', token: 'demo', supervisor: true,
    statisticId: energy.entity_id, start: time(0), end: time(hour),
  }), result)
  assert.deepEqual(sent[0], { type: 'auth', access_token: 'demo' })
  assert.deepEqual(sent[2], {
    id: 2, type: 'recorder/statistics_during_period', start_time: time(0), end_time: time(hour),
    statistic_ids: [energy.entity_id], period: 'hour', units: { energy: 'kWh' }, types: ['sum'],
  })
})
