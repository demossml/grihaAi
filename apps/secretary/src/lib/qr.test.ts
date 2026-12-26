import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { qrMatrix, qrSvg } from "./qr.js";

describe("local QR encoder", () => {
  it("builds a square matrix with finder patterns and renders an SVG", () => {
    const matrix = qrMatrix("https://example.test/app/?invite=A7K2M9QX");
    assert.equal(matrix.length, 29);
    assert.ok(matrix.every((row) => row.length === matrix.length));
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const border = x === 0 || x === 6 || y === 0 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        assert.equal(matrix[y]![x], border || core);
      }
    }
    const known = qrMatrix("A7K2M9QX").map((row) => row.map((cell) => (cell ? "1" : "0")).join(""));
    assert.deepEqual(known, [
      "111111100010101111111",
      "100000101111001000001",
      "101110100110001011101",
      "101110100010001011101",
      "101110101111101011101",
      "100000100011001000001",
      "111111101010101111111",
      "000000000100000000000",
      "101010100100100010010",
      "101101000001011000001",
      "110001110111001111001",
      "001000001001110000000",
      "001011110111001010101",
      "000000001010001001110",
      "111111100100100111011",
      "100000100100001001010",
      "101110101000101001000",
      "101110100111010011010",
      "101110101111011010001",
      "100000100101110000010",
      "111111101001011100111",
    ]);
    const svg = qrSvg("A7K2M9QX");
    assert.match(svg, /^<svg /);
    assert.match(svg, /<path d="M/);
    assert.match(svg, /aria-label="QR-код приглашения"/);
  });

  it("returns no SVG when the payload is too long for supported versions", () => {
    assert.equal(qrSvg("x".repeat(500)), "");
  });
});
