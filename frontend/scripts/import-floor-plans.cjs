// Import only floor geometry. Never publish site availability or run site markup in PASS.
// Download location-plan?bc=...&floor=... responses as map-<bc>-<floor>.json into inputDir.
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const inputDir = process.argv[2];
const out = path.join(__dirname, '../public/floors');
fs.mkdirSync(out, { recursive: true });
async function convert(key) {
  const { html, bc, floor } = JSON.parse(
    fs.readFileSync(path.join(inputDir, 'map-' + key + '.json'), 'utf8'),
  );
  if (key !== bc + '-' + floor) throw Error(key);
  const svg = html.match(/<svg [\s\S]*?<\/svg>/)[0];
  const [, w, h] = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  const rooms = [];
  let base = svg
    .replace(
      /<svg [^>]+>/,
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        w +
        '" height="' +
        h +
        '">',
    )
    .replace(/<path\b[^>]*class="office-shape [^>]+>/g, (tag) => {
      const number = tag.match(/data-room="room-(\d+)"/)[1];
      const d = tag.match(/ d="([^"]+)"/)[1];
      const label = svg.match(
        new RegExp(
          '<text [^>]*id="office-number-' +
            number +
            '"[^>]*><tspan x="([^"]+)" y="([^"]+)"',
        ),
      );
      if (!label) throw Error('Missing number ' + number);
      rooms.push({
        number,
        d,
        x: Math.round(+label[1] + (number.length + 1) * (bc == 6 ? 10 : 6)),
        y: Math.round(+label[2] - 7),
      });
      return '';
    })
    .replace(/<text\b[^>]*class="room-[^>]*>[\s\S]*?<\/text>/g, '');
  if (
    !rooms.length ||
    base.includes('office-shape') ||
    /<(?:image|script|foreignObject)|href=|url\((?!#)/i.test(base)
  )
    throw Error('Check background ' + key);
  await sharp(Buffer.from(base))
    .webp({ quality: 90 })
    .toFile(path.join(out, key + '.webp'));
  fs.writeFileSync(
    path.join(out, key + '.json'),
    JSON.stringify({ width: +w, height: +h, rooms }) + '\n',
  );
  console.log(key, rooms.length);
}
(async () => {
  for (const key of ['4-1', '4-2', '5-1', '5-2', '5-4', '6-1'])
    await convert(key);
})();
