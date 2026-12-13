const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const ROOT = process.cwd();
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function wajib(nama) {
  const v = process.env[nama];
  if (!v) {
    console.error(`Secret/variabel ${nama} belum diisi.`);
    process.exit(1);
  }
  return v;
}

const GEMINI_API_KEY = wajib('GEMINI_API_KEY');
const BOT_TOKEN = wajib('TELEGRAM_BOT_TOKEN');
const CHAT_ID = wajib('TELEGRAM_CHAT_ID');
const REPO = wajib('GITHUB_REPOSITORY');
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const PIXABAY_KEY = process.env.PIXABAY_API_KEY || '';
const BRANCH = process.env.GITHUB_REF_NAME || 'main';
const FONT = path.join(ROOT, 'assets', 'font', 'poppins-bold.ttf');

function aman(teks) {
  let t = String(teks);
  for (const r of [GH_TOKEN, PIXABAY_KEY, GEMINI_API_KEY, BOT_TOKEN]) {
    if (r) t = t.split(r).join('***');
  }
  return t;
}

const baca = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const tidur = (ms) => new Promise((r) => setTimeout(r, ms));
const bersih = (t) => String(t || '').replace(/GAMBAR:/gi, 'Gambar').trim();

const PETUNJUK = {
  tips_digital_marketing:
    'Tulis SATU tips digital marketing yang praktis dan bisa langsung dicoba pemilik UMKM. Beri langkah konkret, bukan teori.',
  sejarah_digital:
    'Tulis SATU fakta sejarah teknologi digital yang menarik, lalu kaitkan singkat dengan manfaatnya bagi usaha kecil.',
  mitos_vs_fakta:
    'Tulis SATU mitos umum tentang website atau pemasaran digital untuk UMKM, lalu jelaskan faktanya.',
};

function buatPrompt(brand, jenis, riwayat) {
  const terpakai = riwayat.topik.slice(-100);
  return [
    `Kamu penulis konten media sosial untuk ${brand.nama_bisnis} (${brand.deskripsi}).`,
    `Bahasa: ${brand.bahasa}. Gaya: ${brand.gaya}.`,
    PETUNJUK[jenis] || PETUNJUK.tips_digital_marketing,
    jenis === 'sejarah_digital' ? brand.arahan_topik_sejarah || '' : '',
    `Panjang caption maksimal ${brand.panjang_maks_karakter} karakter. Awali dengan kalimat pembuka yang menarik.`,
    `Aturan tahun: ${brand.aturan_tahun}`,
    `Hindari: ${brand.hindari.join('; ')}.`,
    'Jangan menulis hashtag, ajakan penutup, atau kata "GAMBAR:" di dalam caption. Emoji boleh, paling banyak dua.',
    'Caption harus utuh dan selesai di akhir kalimat. Jangan memakai daftar bernomor; gunakan paragraf pendek atau poin dengan tanda •.',
    terpakai.length
      ? `Topik yang SUDAH dipakai, jangan diulang atau dibuat mirip: ${terpakai.join(' | ')}.`
      : '',
    'Balas HANYA dengan JSON: {"topik": "judul topik singkat maksimal 8 kata", "caption": "isi caption", "judul_gambar": "judul pendek untuk ditulis di gambar sampul, maksimal 7 kata, tanpa tanda kutip", "kata_kunci_foto": "2 sampai 3 kata bahasa Inggris untuk mencari foto stok yang cocok dan umum, tanpa nama orang atau merek, misalnya: laptop desk, small business"}',
  ]
    .filter(Boolean)
    .join('\n');
}

async function tanyaGemini(prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  for (let percobaan = 1; percobaan <= 3; percobaan++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.9, responseMimeType: 'application/json' },
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      return parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('');
    }
    if ((res.status === 429 || res.status >= 500) && percobaan < 3) {
      await tidur(15000 * percobaan);
      continue;
    }
    throw new Error(`Gemini gagal: HTTP ${res.status} ${aman((await res.text()).slice(0, 300))}`);
  }
}

const jsonDari = (teks) => JSON.parse(teks.replace(/```json|```/g, '').trim());

// ---------- Foto Pixabay ----------
async function cariFoto(kunci, terpakai) {
  if (!PIXABAY_KEY) return null;
  for (const q of [kunci, 'business technology']) {
    if (!q) continue;
    const url = new URL('https://pixabay.com/api/');
    url.searchParams.set('key', PIXABAY_KEY);
    url.searchParams.set('q', q);
    url.searchParams.set('image_type', 'photo');
    url.searchParams.set('orientation', 'vertical');
    url.searchParams.set('min_width', '700');
    url.searchParams.set('safesearch', 'true');
    url.searchParams.set('per_page', '30');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Pixabay gagal: HTTP ${res.status}`);
    const data = await res.json();
    const calon = (data.hits || []).filter((h) => h.largeImageURL && !terpakai.includes(h.id)).slice(0, 10);
    if (calon.length) {
      const h = calon[Math.floor(Math.random() * calon.length)];
      return { id: h.id, url: h.largeImageURL };
    }
  }
  return null;
}

async function unduh(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Unduh foto gagal: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---------- Sampul ----------
function bungkus(ctx, teks, lebarMaks) {
  const kata = teks.split(/\s+/).filter(Boolean);
  const baris = [];
  let sekarang = '';
  for (const k of kata) {
    const coba = sekarang ? `${sekarang} ${k}` : k;
    if (!sekarang || ctx.measureText(coba).width <= lebarMaks) sekarang = coba;
    else {
      baris.push(sekarang);
      sekarang = k;
    }
  }
  if (sekarang) baris.push(sekarang);
  return baris;
}

async function buatKartu(fotoBuffer, judul) {
  if (!fs.existsSync(FONT)) throw new Error('File font assets/font/poppins-bold.ttf tidak ditemukan.');
  GlobalFonts.registerFromPath(FONT, 'PromosikitaPoppins');

  const W = 1080;
  const H = 1350;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  const img = await loadImage(fotoBuffer);
  const skala = Math.max(W / img.width, H / img.height);
  const w = img.width * skala;
  const h = img.height * skala;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);

  ctx.fillStyle = 'rgba(0,0,0,0.38)';
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, H * 0.45, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 12;

  let ukuran = 96;
  let baris = [];
  do {
    ctx.font = `${ukuran}px PromosikitaPoppins`;
    baris = bungkus(ctx, judul, W - 160);
    if (baris.length > 5) ukuran -= 6;
  } while (baris.length > 5 && ukuran > 48);

  const tinggiBaris = ukuran * 1.22;
  const total = tinggiBaris * baris.length;
  const mulai = H * 0.52 - total / 2 + tinggiBaris / 2;

  ctx.fillStyle = '#ffd34d';
  ctx.fillRect(W / 2 - 60, mulai - tinggiBaris / 2 - 40, 120, 8);

  ctx.fillStyle = '#ffffff';
  baris.forEach((b, i) => ctx.fillText(b, W / 2, mulai + i * tinggiBaris));

  ctx.font = '42px PromosikitaPoppins';
  ctx.fillText('Promosikita', W / 2, H - 90);

  return canvas.encode('jpeg', { quality: 88 });
}

// ---------- Simpan sampul di cabang "kartu" ----------
function git(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
  } catch (e) {
    throw new Error(`git ${args[0]} gagal: ${aman(e.stderr || e.message).slice(0, 300)}`);
  }
}

function unggahKartu(jpeg) {
  if (!GH_TOKEN) throw new Error('GITHUB_TOKEN tidak tersedia.');
  const nama = `kartu-${Date.now()}.jpg`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kartu-'));
  git(['init', '-q', '-b', 'kartu'], dir);
  git(['config', 'user.name', 'github-actions[bot]'], dir);
  git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'], dir);
  fs.writeFileSync(path.join(dir, nama), jpeg);
  git(['add', nama], dir);
  git(['commit', '-q', '-m', 'Sampul terbaru'], dir);
  git(['push', '-q', '--force', `https://x-access-token:${GH_TOKEN}@github.com/${REPO}.git`, 'kartu'], dir);
  return `https://raw.githubusercontent.com/${REPO}/refs/heads/kartu/${nama}`;
}

async function tungguAktif(url) {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, { method: 'HEAD' });
      if (r.ok) return true;
    } catch (e) {
      // coba lagi
    }
    await tidur(5000);
  }
  return false;
}

function gambarCadangan() {
  const files = fs
    .readdirSync(path.join(ROOT, 'images'))
    .filter((f) => /^promosikita-\d+\.jpe?g$/i.test(f));
  if (!files.length) throw new Error('Tidak ada gambar cadangan di folder images/.');
  const file = files[Math.floor(Math.random() * files.length)];
  return `https://raw.githubusercontent.com/${REPO}/refs/heads/${BRANCH}/images/${encodeURIComponent(file)}`;
}

// ---------- Telegram ----------
async function telegram(metode, isi) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${metode}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT_ID, ...isi }),
  });
  if (!res.ok) throw new Error(`Telegram ${metode} gagal: HTTP ${res.status} ${aman((await res.text()).slice(0, 200))}`);
}

// ---------- Alur utama ----------
(async () => {
  const brand = baca('brand.json');
  const riwayat = baca('riwayat.json');
  riwayat.topik = riwayat.topik || [];
  riwayat.foto_terpakai = riwayat.foto_terpakai || [];

  const jenis = brand.jenis_konten[riwayat.topik.length % brand.jenis_konten.length];

  const hasil = jsonDari(await tanyaGemini(buatPrompt(brand, jenis, riwayat)));
  if (!hasil.topik || !hasil.caption) throw new Error('Balasan Gemini tidak lengkap.');

  let caption = bersih(hasil.caption);
  if (caption.length > brand.panjang_maks_karakter) {
    const ulang = await tanyaGemini(
      `Persingkat caption berikut menjadi maksimal ${brand.panjang_maks_karakter} karakter tanpa memotong kalimat dan tanpa daftar bernomor. Pertahankan makna dan gaya bahasanya. Balas HANYA dengan JSON: {"caption": "..."}\n\n${caption}`
    );
    try {
      const pendek = bersih(jsonDari(ulang).caption);
      if (pendek && pendek.length < caption.length) caption = pendek;
    } catch (e) {
      // pakai caption asli
    }
  }

  const judul = bersih(hasil.judul_gambar).replace(/["“”]/g, '').slice(0, 70) || String(hasil.topik).trim();

  let gambarUrl;
  let fotoId = null;
  let catatan = '';
  try {
    const foto = await cariFoto(bersih(hasil.kata_kunci_foto), riwayat.foto_terpakai);
    if (!foto) throw new Error('Foto tidak ditemukan.');
    const jpeg = await buatKartu(await unduh(foto.url), judul);
    gambarUrl = unggahKartu(jpeg);
    fotoId = foto.id;
    if (!(await tungguAktif(gambarUrl))) console.warn('Link sampul belum aktif saat dicek, lanjut.');
  } catch (e) {
    console.error(`Sampul otomatis gagal: ${aman(e.message)}`);
    gambarUrl = gambarCadangan();
    catatan = '\n(Sampul otomatis gagal, memakai gambar cadangan.)';
  }

  try {
    await telegram('sendPhoto', {
      photo: gambarUrl,
      caption: `Sampul draf. Balas pesan teks di bawah ini dengan OK untuk memposting.${catatan}`,
    });
  } catch (e) {
    console.warn(`Foto pratinjau tidak terkirim: ${aman(e.message)}`);
  }

  const teks = [caption, brand.ajakan, brand.hashtag.join(' '), `GAMBAR: ${gambarUrl}`].join('\n\n');
  await telegram('sendMessage', { text: teks, link_preview_options: { is_disabled: true } });

  riwayat.topik.push(String(hasil.topik).trim());
  if (fotoId) riwayat.foto_terpakai = [...riwayat.foto_terpakai, fotoId].slice(-300);
  fs.writeFileSync(path.join(ROOT, 'riwayat.json'), JSON.stringify(riwayat, null, 2) + '\n');

  console.log(`Draf terkirim. Jenis: ${jenis}. Topik: ${hasil.topik}. Foto: ${fotoId || 'cadangan'}`);
})().catch((e) => {
  console.error(aman(e.message));
  process.exit(1);
});
