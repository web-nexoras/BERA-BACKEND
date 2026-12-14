"use strict";

const mongoose = require("mongoose");

const counterSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    seq: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

counterSchema.statics.nextSequence = async function nextSequence(key, session = null) {
  const options = {
    upsert: true,
    returnDocument: "after",
    setDefaultsOnInsert: true,
    ...(session ? { session } : {}),
  };
  try {
    const doc = await this.findOneAndUpdate({ key }, { $inc: { seq: 1 } }, options);
    return doc.seq;
  } catch (err) {
    if (err?.code === 11000) {
      const doc = await this.findOneAndUpdate({ key }, { $inc: { seq: 1 } }, options);
      return doc.seq;
    }
    throw err;
  }
};

module.exports = mongoose.model("Counter", counterSchema);
