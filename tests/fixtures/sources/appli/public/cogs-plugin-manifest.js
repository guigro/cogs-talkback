module.exports =
  /** @type {const} */
  ({
    name: "Compiled screen",
    version: "1.0",
    config: [],
    events: { fromCogs: [{ name: "wrong" }], toCogs: [] },
    state: [{ name: "Progress", value: { type: "number", default: 0 }, writableFromCogs: true }],
    media: { audio: true, video: true, images: true },
  });
