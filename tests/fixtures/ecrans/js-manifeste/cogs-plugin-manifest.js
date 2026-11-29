module.exports =
  /**
   * @type {const}
   */
  ({
    name: "Screen with JS manifest",
    version: "1.1",
    config: [],
    events: {
      fromCogs: [{ name: "wrong" }],
      toCogs: [],
    },
    state: [
      { name: "Progress", value: { type: "number", integer: true, min: 0, default: 0 }, writableFromCogs: true },
    ],
    media: { audio: true, video: true, images: true },
  });
