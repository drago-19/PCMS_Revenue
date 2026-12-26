import assert from "node:assert/strict";
import test from "node:test";
import { normalizeShopName } from "../src/lib/shop-name";

test("shop-name: merges case/punctuation variants into the canonical shop name", () => {
  assert.equal(normalizeShopName("kukid.shop"), "Kukid Shop");
  assert.equal(normalizeShopName("Kukid.Shop"), "Kukid Shop");
  assert.equal(normalizeShopName("kukid shop"), "Kukid Shop");
  assert.equal(normalizeShopName("  KUKID   SHOP "), "Kukid Shop");
  assert.equal(normalizeShopName("Kissi Studio"), "Kissi Studio");
  assert.equal(normalizeShopName("kissi.studio"), "Kissi Studio");
  assert.equal(normalizeShopName("kiddee shop"), "Kiddee Shop");
  assert.equal(normalizeShopName("PPOP"), "PPOP");
  assert.equal(normalizeShopName(""), null);
  assert.equal(normalizeShopName(null), null);
});
