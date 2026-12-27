// Public example only. Real layouts are private server data and never build inputs.
// Dimensions use metres, Y is up, and the camera looks toward the back (-Z).
export function demoPlan() {
  const turn = Math.PI / 2;
  return {
    outline: [
      [0, 0],
      [10, 0],
      [10, 7],
      [0, 7],
    ],
    zones: [
      ['全屋', 0, 0, 10, 7],
      ['会客区', 0, 0, 5.9, 4],
      ['休息区', 5.9, 0, 10, 4],
      ['办公区', 6.5, 4, 10, 7],
      ['宠物区', 0, 4, 3.1, 7],
      ['用餐区', 3.1, 4, 6.5, 7],
    ],
    lights: [
      [3, 2, 1.8, 0xffc88a],
      [7.6, 1.8, 1.8, 0xffb95b],
      [8.4, 1.9, 5.4, 0x9ebdff],
      [1.5, 1.6, 5.5, 0xffc46a],
      [4.8, 2, 5.4, 0xffa853],
    ],
    commands: [
      ['wall', 0, 0, 10, 0, 1.6],
      ['wall', 0, 0, 0, 4, 1.45],
      ['wall', 10, 0, 10, 4, 1.45],
      ['wall', 5.9, 0, 5.9, 3, 1.45],
      ['wall', 0, 4, 3.1, 4, 1.12, 0xd7e2ce],
      ['wall', 3.1, 4, 3.1, 5.6, 0.68],
      ['wall', 0, 4, 0, 7, 0.28],
      ['wall', 0, 7, 10, 7, 0.15],
      ['wall', 6.5, 4, 10, 4, 1.24, 0xd2deda],
      ['wall', 6.5, 4, 6.5, 5.7, 0.76],
      ['wall', 6.5, 6.7, 6.5, 7, 0.19],
      ['wall', 10, 4, 10, 7, 0.29],
      ['window', 0, 1.9, turn, 1.8],
      ['window', 4.65, 0, 0, 1.6],
      ['window', 10, 1.8, -turn, 1.65],
      ['art', 1.8, 0.09, 1.06, 0, 0.56, 0.74],
      ['art', 2.45, 0.09, 1.11, 0, 0.48, 0.57, 1],
      ['plant', 0.44, 0.54, 0.82],
      ['sofa', 2.17, 0.72],
      ['rug', 2.2, 1.94, 2.86, 2.16],
      ['coffee', 2.11, 1.93, 0.12],
      ['armchair', 3.56, 2.36, -2.31],
      ['cabinet', 4.95, 0.41, 1.27, 0.61, 0.46],
      ['plant', 4.67, 0.38, 0.48, 0.62],
      ['plant', 0.45, 3.55, 0.82],
      ['bed', 7.25, 1.6],
      ['rug', 7.34, 2, 2.5, 2.35, 0xe9cd9f, 0xffe6c3],
      ['nap', 7.47, 1.86, 0.73, -0.52],
      ['cabinet', 6.25, 0.6, 0.49, 0.46, 0.42],
      ['cabinet', 8.31, 0.6, 0.49, 0.46, 0.42],
      ['lamp', 6.25, 0.56, 0.47, 0.76],
      ['plant', 9.5, 0.52, 0.94],
      ['cabinet', 9.68, 2.23, 1.68, 0.42, 0.42, -turn],
      ['art', 7.19, 0.092, 1.25, 0, 0.48, 0.51, 1],
      ['ottoman', 8.21, 3.38],
      ['plant', 9.63, 3.55, 0.57],
      ['computer', 8.42, 4.51, 0],
      ['deskChair', 8.51, 5.38, 2.87],
      ['rug', 8.41, 5.74, 1.7, 1.63, 0xf1dca4, 0xc28d55],
      ['shelves', 6.74, 5.1, turn],
      ['plant', 9.58, 4.55, 0.62],
      ['plant', 9.58, 6.6, 0.53],
      ['art', 0.73, 4.097, 0.76, 0, 0.47, 0.57],
      ['art', 1.29, 4.097, 0.75, 0, 0.37, 0.44, 1],
      ['mat', 1.04, 4.58, 1.5, 0.69, 0x89ae99],
      ['tree', 2.56, 4.6, -0.22],
      ['petRug', 1.46, 5.8],
      ['kitten', 1.62, 5.69, -0.35],
      ['mat', 0.63, 6.4, 0.94, 0.89, 0xdcbd9b],
      ['ball', 1.72, 6.61, 0.072, 0xc76437],
      ['ball', 1.91, 6.54, 0.07, 0xf3b13f],
      ['dining', 4.86, 5.41],
      ['plant', 6.11, 6.6, 0.73],
    ],
    // Slots are preferred model locations, not entity records. [x, z, y, yaw].
    slots: {
      vacuum: [4.42, 2.6, 0, -0.2],
      dock: [3.83, 0.4, 0, 0],
      washer: [5.43, 1.74, 0, -turn],
      camera: [5.31, 0.41, 0.61, -0.24],
      heater1: [0.22, 2.6, 0, turn],
      feeder: [0.67, 4.58, 0, 0.13],
      fountain: [1.36, 4.56, 0, 0],
      litter: [0.63, 6.4, 0, 0.57],
      ac: [8.55, 0.21, 1.07, 0],
      dryer: [6.26, 3.47, 0, 0.2],
      tv: [9.71, 2.28, 0.42, -turn],
      speaker: [8.26, 0.62, 0.46, 0],
      heater2: [7.19, 6.48, 0, 0.08],
      heater3: [9.77, 5.71, 0, -turn],
      fan: [7.32, 4.97, 0, 0.6],
      plug: [9.29, 4.12, 0.83, 0],
      doorbell: [3.21, 5.22, 0.45, turn],
      generic: [4.24, 3.53, 0, 0],
    },
  };
}

// Prefix before | is required. Positions and angles are signed. Positive
// dimensions, colors and integer counts have separate limits so an RGB
// integer cannot inadvertently become a loop bound or a mesh dimension.
const commands = {
  wall: 'pppp|dcd',
  window: 'pppd|dp',
  art: 'ppppdd|f',
  plant: 'pp|dp',
  rug: 'ppdd|cc',
  books: 'ppp|nd',
  lamp: 'ppp|d',
  cabinet: 'ppddd|p',
  box: 'pppdddc',
  seat: 'pppc|p',
  armchair: 'ppp',
  sofa: 'pp|p',
  coffee: 'pp|p',
  dining: 'pp',
  nap: 'pppp',
  bed: 'pp|p',
  ottoman: 'pp|p',
  deskChair: 'ppp|cc',
  computer: 'ppf|p',
  shelves: 'ppp',
  sideTable: 'pp',
  tree: 'ppp',
  petRug: 'pp',
  kitten: 'ppp',
  mat: 'ppddc',
  ball: 'ppdc',
};
const argument = {
  p: (x) => Number.isFinite(x) && Math.abs(x) <= 24,
  d: (x) => Number.isFinite(x) && x > 0 && x <= 16,
  c: (x) => Number.isInteger(x) && x >= 0 && x <= 0xffffff,
  f: (x) => x === 0 || x === 1,
  n: (x) => Number.isInteger(x) && x >= 0 && x <= 16,
};
function tuple(row, signature) {
  const [required, optional = ''] = signature.split('|');
  const complete = required + optional;
  return (
    Array.isArray(row) &&
    row.length >= required.length &&
    row.length <= complete.length &&
    row.every((x, i) => argument[complete[i]](x))
  );
}
function areaTwice(points) {
  return Math.abs(
    points.reduce((sum, [x, z], i) => {
      const [u, v] = points[(i + 1) % points.length];
      return sum + x * v - z * u;
    }, 0)
  );
}

export function checkPlan({ outline, zones, commands: items, lights = [] }) {
  if (
    !Array.isArray(outline) ||
    outline.length < 3 ||
    outline.length > 256 ||
    !outline.every((row) => tuple(row, 'pp')) ||
    areaTwice(outline) < 0.01 ||
    !Array.isArray(zones) ||
    !zones.length ||
    zones.length > 64 ||
    !zones.every(
      (row) =>
        Array.isArray(row) &&
        typeof row[0] === 'string' &&
        tuple(row.slice(1), 'pppp') &&
        row[1] < row[3] &&
        row[2] < row[4]
    ) ||
    !Array.isArray(lights) ||
    lights.length > 8 ||
    !lights.every((row) => tuple(row, 'pppc')) ||
    !Array.isArray(items) ||
    items.length > 240 ||
    !items.every(
      (row) =>
        Array.isArray(row) &&
        typeof row[0] === 'string' &&
        Object.prototype.hasOwnProperty.call(commands, row[0]) &&
        tuple(row.slice(1), commands[row[0]])
    )
  ) {
    throw new TypeError('户型参数无效');
  }
}
