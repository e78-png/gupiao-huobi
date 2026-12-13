/**
 * 瘦身 Natural Earth 110m 國家 GeoJSON，只保留 ECharts registerMap 需要的欄位。
 * 來源：https://github.com/nvkelso/natural-earth-vector （public domain，無著作權限制）
 * 原始檔：ne_110m_admin_0_countries.geojson
 * 網址：https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson
 * 輸入：src/data/world-110m-raw.geojson（缺少時自動下載）
 * 輸出：src/data/world-110m.json
 *
 * 用法：node scripts/slim-world.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "src", "data");
const rawPath = join(dataDir, "world-110m-raw.geojson");
const SOURCE_URL =
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson";

const round = (value, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const roundCoords = (coords) => {
  if (typeof coords[0] === "number") return [round(coords[0]), round(coords[1])];
  return coords.map(roundCoords);
};

if (!existsSync(rawPath)) {
  console.log("下載原始 GeoJSON：", SOURCE_URL);
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error("下載失敗：" + response.status);
  writeFileSync(rawPath, await response.text());
}

const raw = JSON.parse(readFileSync(rawPath, "utf8"));

const features = raw.features.map((feature) => {
  const properties = feature.properties || {};
  return {
    type: "Feature",
    properties: {
      name: properties.NAME || properties.name || "",
      ISO_A3: properties.ISO_A3 || "",
      ADM0_A3: properties.ADM0_A3 || "",
    },
    geometry: {
      type: feature.geometry.type,
      coordinates: roundCoords(feature.geometry.coordinates),
    },
  };
});

const out = { type: "FeatureCollection", features };
const target = join(dataDir, "world-110m.json");
writeFileSync(target, JSON.stringify(out));
console.log("features:", features.length);
console.log("bytes:", readFileSync(target).length);
