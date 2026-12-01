import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCleaningResponse } from "../../../src/services/cleaning/validate.js";

describe("parseCleaningResponse", () => {
  it("валидный JSON → структурированный вердикт", () => {
    const r = parseCleaningResponse(
      '{"verdict":"remarks","zone":"бар","ok":["стойка"],"issues":["мусор"],"confidence":0.8}',
    );
    assert.equal(r.verdict, "remarks");
    assert.equal(r.zone, "бар");
    assert.deepEqual(r.ok, ["стойка"]);
    assert.deepEqual(r.issues, ["мусор"]);
    assert.equal(r.confidence, 0.8);
  });

  it("markdown-ограждение вокруг JSON допускается", () => {
    const r = parseCleaningResponse(
      'Вот результат:\n```json\n{"verdict":"ok","zone":"столы","ok":[],"issues":[],"confidence":0.9}\n```',
    );
    assert.equal(r.verdict, "ok");
    assert.equal(r.zone, "столы");
  });

  it("битый JSON → unknown, никогда bad", () => {
    const r = parseCleaningResponse("совсем не json");
    assert.equal(r.verdict, "unknown");
    assert.deepEqual(r.issues, []);
    assert.equal(r.confidence, 0);
  });

  it("bad с низкой уверенностью понижается до unknown", () => {
    const r = parseCleaningResponse(
      '{"verdict":"bad","zone":"санузел","issues":["грязь"],"confidence":0.3}',
    );
    assert.equal(r.verdict, "unknown");
    assert.deepEqual(r.issues, ["грязь"]);
  });

  it("bad с достаточной уверенностью сохраняется", () => {
    const r = parseCleaningResponse(
      '{"verdict":"bad","zone":"санузел","issues":["грязь"],"confidence":0.7}',
    );
    assert.equal(r.verdict, "bad");
  });

  it("ok с замечаниями → remarks", () => {
    const r = parseCleaningResponse(
      '{"verdict":"ok","zone":"бар","ok":[],"issues":["пятно"],"confidence":0.9}',
    );
    assert.equal(r.verdict, "remarks");
  });

  it("issues обрезаются до 3, пустые/нестроковые отбрасываются", () => {
    const r = parseCleaningResponse(
      '{"verdict":"remarks","zone":"бар","issues":["a","b","c","d",42,"  "],"confidence":0.8}',
    );
    assert.deepEqual(r.issues, ["a", "b", "c"]);
  });

  it("confidence клампится в 0..1", () => {
    assert.equal(parseCleaningResponse('{"verdict":"ok","confidence":5}').confidence, 1);
    assert.equal(parseCleaningResponse('{"verdict":"ok","confidence":-1}').confidence, 0);
    assert.equal(parseCleaningResponse('{"verdict":"ok","confidence":"x"}').confidence, 0);
  });

  it("зона из подписи приоритетнее зоны модели", () => {
    const r = parseCleaningResponse('{"verdict":"ok","zone":"бар","confidence":0.9}', {
      zone: "санузел",
    });
    assert.equal(r.zone, "санузел");
  });

  it("синонимы вердиктов нормализуются", () => {
    assert.equal(parseCleaningResponse('{"verdict":"чисто","confidence":1}').verdict, "ok");
    assert.equal(
      parseCleaningResponse('{"verdict":"needs_attention","confidence":1}').verdict,
      "remarks",
    );
    assert.equal(parseCleaningResponse('{"verdict":"что-то","confidence":1}').verdict, "unknown");
  });

  it("неизвестная зона сохраняется как текст (не теряется)", () => {
    const r = parseCleaningResponse('{"verdict":"ok","zone":"вход","confidence":0.9}');
    assert.equal(r.zone, "вход");
  });
});
