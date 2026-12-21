// Reads the machine-readable zone (the two <<< lines) of a passport photo and turns it into order fields.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const LISTS = require('./lists');

const TESSDATA = path.join(__dirname, 'ocr');
const WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<';

// ICAO nationality code → 1st Formations nationality name
const NAT = {
  AZE: 'Azerbaijani', TUR: 'Turkish', GEO: 'Georgian', RUS: 'Russian', UKR: 'Ukrainian', POL: 'Polish', KAZ: 'Kazakh', UZB: 'Uzbek',
  KGZ: 'Kyrgyz', TJK: 'Tajik', TKM: 'Turkmen', ARM: 'Armenian', BLR: 'Belarusian', MDA: 'Moldovan', IRN: 'Iranian', IRQ: 'Iraqi',
  GBR: 'British', GBD: 'British', GBN: 'British', GBO: 'British', IRL: 'Irish', DEU: 'German', D: 'German', FRA: 'French', ITA: 'Italian',
  ESP: 'Spanish', PRT: 'Portuguese', NLD: 'Dutch', BEL: 'Belgian', AUT: 'Austrian', CHE: 'Swiss', SWE: 'Swedish', NOR: 'Norwegian',
  DNK: 'Danish', FIN: 'Finnish', CZE: 'Czech', SVK: 'Slovak', HUN: 'Hungarian', ROU: 'Romanian', BGR: 'Bulgarian', GRC: 'Greek',
  HRV: 'Croatian', SRB: 'Serbian', SVN: 'Slovenian', LTU: 'Lithuanian', LVA: 'Latvian', EST: 'Estonian', USA: 'American',
  CAN: 'Canadian', AUS: 'Australian', IND: 'Indian', PAK: 'Pakistani', BGD: 'Bangladeshi', CHN: 'Chinese', ARE: 'Emirati',
  SAU: 'Saudi Arabian', QAT: 'Qatari', EGY: 'Egyptian', ISR: 'Israeli', JOR: 'Jordanian', LBN: 'Lebanese', SYR: 'Syrian',
  NGA: 'Nigerian', MAR: 'Moroccan', DZA: 'Algerian', TUN: 'Tunisian', AFG: 'Afghan', MNG: 'Mongolian', CYP: 'Cypriot',
};

const val = c => c === '<' ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55;
const check = s => String([...s].reduce((t, c, i) => t + val(c) * [7, 3, 1][i % 3], 0) % 10);
const toDigit = s => s.replace(/O|Q|D/g, '0').replace(/I|L/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/B/g, '8').replace(/G/g, '6');
const toAlpha = s => s.replace(/0/g, 'O').replace(/1/g, 'I').replace(/2|7/g, 'Z').replace(/5/g, 'S').replace(/8/g, 'B').replace(/6/g, 'G');
const titleCase = s => s.toLowerCase().replace(/(^|[\s-])\S/g, m => m.toUpperCase());

function runTesseract(file) {
  return new Promise((resolve, reject) => execFile('tesseract',
    [file, '-', '--tessdata-dir', TESSDATA, '-l', 'mrz', '--psm', '6', '-c', 'tessedit_char_whitelist=' + WHITELIST],
    { timeout: 60000, maxBuffer: 4 << 20 }, (err, out) => err ? reject(err) : resolve(out)));
}

// Find the two 44-character passport lines (TD3) in the OCR text, fixing stray characters with the check digits
function findTd3(text) {
  const rows = text.split('\n').map(l => l.replace(/\s/g, '').toUpperCase()).filter(l => l.length >= 30);
  for (let i = 0; i < rows.length; i++) {
    const r2raw = rows[i];
    if (!/\d/.test(r2raw)) continue;
    for (let off = 0; off + 44 <= r2raw.length + 1; off++) {
      let l2 = r2raw.slice(off, off + 44).padEnd(44, '<');
      const doc = l2.slice(0, 9), nat = toAlpha(l2.slice(10, 13)), dob = toDigit(l2.slice(13, 19)), sex = l2[20], exp = toDigit(l2.slice(21, 27));
      const okDob = check(dob) === toDigit(l2[19]), okExp = check(exp) === toDigit(l2[27]), okDoc = check(doc) === toDigit(l2[9]);
      if (!(okDob && okExp)) continue;
      // line 1 is the row just above
      let l1 = (rows[i - 1] || '').replace(/^[^P]*(?=P)/, '');
      const names = l1.slice(5).replace(/<+$/, '');
      const [sur, given = ''] = names.split('<<');
      return {
        surname: titleCase(sur.replace(/</g, ' ').trim()),
        given: titleCase(given.replace(/</g, ' ').trim()),
        nationalityCode: nat.replace(/</g, ''),
        dob, sex, doc: doc.replace(/</g, ''), expiry: exp,
        checks: { doc: okDob && okDoc, names: !!sur },
        raw: [l1, l2],
      };
    }
  }
  return null;
}

function dobIso(yymmdd) {
  const yy = +yymmdd.slice(0, 2), now = new Date().getFullYear() % 100;
  return `${yy > now ? 1900 + yy : 2000 + yy}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
}

async function readPassport(buffer) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-'));
  try {
    const base = sharp(buffer).rotate().grayscale().normalize();
    for (const angle of [0, 90, 270, 180]) {          // photos taken sideways or upside down
      const file = path.join(tmp, `p${angle}.png`);
      await base.clone().rotate(angle).resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: false }).png().toFile(file);
      const td3 = findTd3(await runTesseract(file));
      if (td3) return td3;
    }
    return null;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function toOrder(p) {
  const nationality = NAT[p.nationalityCode] || '';
  return {
    title: p.sex === 'F' ? 'Ms' : 'Mr',
    first_name: p.given,
    last_name: p.surname,
    dob: dobIso(p.dob),
    nationality: LISTS.NATIONALITIES.includes(nationality) ? nationality : '',
    phone: String(Math.floor(100000000 + Math.random() * 900000000)),   // placeholder, you replace it at the end
  };
}

module.exports = { readPassport, toOrder, findTd3, check };
