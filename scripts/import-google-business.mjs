#!/usr/bin/env node
/**
 * Import Google Business Profile into /uslugi (Supabase: service_providers + service_reviews).
 *
 * Usage:
 *   node scripts/import-google-business.mjs "<google-url>" --dry-run
 *   node scripts/import-google-business.mjs "<google-url>" --publish --category instalacje
 *   node scripts/import-google-business.mjs --json /tmp/business.json --publish
 *
 * Flags:
 *   --dry-run                Preview mapped JSON without writing to Supabase (default if --publish is omitted)
 *   --publish                Insert provider and reviews into Supabase
 *   --json <path>            Load raw business JSON directly (skips URL resolution / scraping)
 *   --category <id>          Force categoryId: instalacje | remonty | stolarz | ogrod | auto
 *   --status <status>        verified | pending_verification (default: verified)
 *   --max-reviews <n>        Max reviews to import (default: 10)
 *   --out <path>             Write mapped payload JSON to file
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const VALID_CATEGORIES = ['instalacje', 'remonty', 'stolarz', 'ogrod', 'okna', 'auto'];

const CATEGORY_KEYWORDS = {
  instalacje: [
    'hydraulik', 'instalac', 'ogrzewan', 'pompa ciepl', 'pompy ciepl', 'gaz', 'elektryk',
    'klimatyzac', 'kotlown', 'kotłown', 'sanitar', 'kanaliz', 'wod-kan', 'sep', 'plumb',
    'electric', 'hvac', 'heating',
  ],
  remonty: [
    'remont', 'wykonczen', 'wykończen', 'glazur', 'lazien', 'łazien', 'malowan', 'gladzi',
    'gładzi', 'zabudow', 'g-k', 'elewac', 'dociepl', 'budowl', 'kafelk', 'tynk', 'podlog',
    'podłog', 'general_contractor', 'painter', 'roofing', 'renovat',
  ],
  stolarz: [
    'stolar', 'mebl', 'kuchni', 'szaf', 'garderob', 'schod', 'drzwi', 'okn', 'okien',
    'drewn', 'blat', 'carpenter', 'furniture', 'cabinet',
  ],
  ogrod: [
    'ogrod', 'ogród', 'trawnik', 'kostk', 'brukow', 'nawadn', 'drzew', 'zieleni',
    'taras', 'ogrodzen', 'landscap', 'garden', 'paving', 'tree',
  ],
  okna: [
    'okna', 'okno', 'drzwi', 'bram', 'rolet', 'zaluzj', 'żaluzj', 'pergola',
    'zabudowy taras', 'zabudowa taras', 'witryn', 'stolarka otworow', 'moskitier', 'window',
  ],
  auto: [
    'auto', 'mechanik', 'samochod', 'wulkanizac', 'opon', 'detailing', 'klimatyzacja sam',
    'diagnostyk', 'pomoc drogow', 'lakierni', 'blachar', 'serwis pojazd', 'warsztat',
    'car_repair', 'car_wash', 'tire', 'mechanic', 'towing',
  ],
};

const CATEGORY_DEFAULT_TAGS = {
  instalacje: ['Instalacje wod-kan i CO', 'Pogotowie hydrauliczne', 'Pompy ciepła i kotłownie', 'Instalacje elektryczne SEP'],
  remonty: ['Wykończenia pod klucz', 'Łazienki i glazurnik', 'Malowanie i gładzie', 'Zabudowy G-K i poddasza'],
  stolarz: ['Kuchnie na wymiar', 'Szafy wnękowe i garderoby', 'Montaż drzwi i okien', 'Schody drewniane'],
  ogrod: ['Pielęgnacja ogrodów', 'Układanie kostki brukowej', 'Systemy nawadniania', 'Tarasy i ogrodzenia'],
  okna: ['Okna PCV i aluminium', 'Drzwi zewnętrzne', 'Bramy garażowe', 'Zabudowy tarasów'],
  auto: ['Mechanika pojazdowa', 'Diagnostyka komputerowa', 'Wulkanizacja i opony', 'Serwis klimatyzacji'],
};

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function parseArgs(argv) {
  const opts = {
    url: null,
    jsonPath: null,
    category: null,
    status: 'verified',
    maxReviews: 10,
    publish: false,
    dryRun: true,
    outPath: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--publish') {
      opts.publish = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
      opts.publish = false;
    } else if (arg === '--json' && argv[i + 1]) {
      opts.jsonPath = argv[++i];
    } else if (arg === '--category' && argv[i + 1]) {
      opts.category = argv[++i];
    } else if (arg === '--status' && argv[i + 1]) {
      opts.status = argv[++i];
    } else if (arg === '--max-reviews' && argv[i + 1]) {
      opts.maxReviews = Math.max(0, Number.parseInt(argv[++i], 10) || 10);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outPath = argv[++i];
    } else if (!arg.startsWith('--') && !opts.url) {
      opts.url = arg;
    }
  }

  if (opts.category && !VALID_CATEGORIES.includes(opts.category)) {
    throw new Error(`Nieznana kategoria "${opts.category}". Dozwolone: ${VALID_CATEGORIES.join(', ')}`);
  }
  if (!['verified', 'pending_verification'].includes(opts.status)) {
    throw new Error(`Nieznany status "${opts.status}". Dozwolone: verified, pending_verification`);
  }
  return opts;
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function extractStreetAndCity(formattedAddress) {
  if (!formattedAddress) {
    return { street: 'Mińsk Mazowiecki', city: 'Mińsk Mazowiecki' };
  }
  const parts = String(formattedAddress)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  // Typical Polish format: "Warszawska 123, 05-300 Mińsk Mazowiecki, Polska"
  const first = parts[0] || '';
  const second = parts[1] || '';
  const street = first.replace(/^ul\.?\s+/i, '').trim() || 'Mińsk Mazowiecki';
  const cityMatch = second.replace(/\b\d{2}-\d{3}\b/g, '').trim();
  const city = cityMatch || 'Mińsk Mazowiecki';
  return { street, city };
}

function detectCategory(raw) {
  const haystack = [
    raw.businessName,
    raw.name,
    raw.description,
    raw.categoryHint,
    ...(Array.isArray(raw.types) ? raw.types : []),
    ...(Array.isArray(raw.tags) ? raw.tags : []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  let bestCat = null;
  let bestScore = 0;

  for (const [catId, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    let score = 0;
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCat = catId;
    }
  }

  return { categoryId: bestCat || 'remonty', confidence: bestScore };
}

async function resolveGoogleUrl(inputUrl) {
  try {
    const res = await fetch(inputUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      },
    });
    return res.url || inputUrl;
  } catch {
    return inputUrl;
  }
}

function extractQueryFromGoogleUrl(resolvedUrl) {
  try {
    const u = new URL(resolvedUrl);
    const placeMatch = u.pathname.match(/\/maps\/place\/([^/]+)/i);
    if (placeMatch) return decodeURIComponent(placeMatch[1].replace(/\+/g, ' '));
    const q = u.searchParams.get('q') || u.searchParams.get('query');
    if (q) return q;
  } catch {
    // ignore
  }
  return null;
}

async function fetchViaPlacesApi(query, apiKey) {
  const searchRes = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': [
        'places.id',
        'places.displayName',
        'places.formattedAddress',
        'places.nationalPhoneNumber',
        'places.internationalPhoneNumber',
        'places.websiteUri',
        'places.types',
        'places.primaryTypeDisplayName',
        'places.editorialSummary',
        'places.rating',
        'places.userRatingCount',
        'places.reviews',
      ].join(','),
    },
    body: JSON.stringify({
      textQuery: query,
      languageCode: 'pl',
      regionCode: 'PL',
      maxResultCount: 1,
    }),
  });

  if (!searchRes.ok) {
    const text = await searchRes.text();
    throw new Error(`Google Places API error (${searchRes.status}): ${text}`);
  }

  const data = await searchRes.json();
  const place = data.places?.[0];
  if (!place) return null;

  return {
    sourceUrl: query,
    businessName: place.displayName?.text || '',
    name: place.displayName?.text || '',
    formattedAddress: place.formattedAddress || '',
    phone: place.nationalPhoneNumber || place.internationalPhoneNumber || '',
    website: place.websiteUri || '',
    description: place.editorialSummary?.text || '',
    categoryHint: place.primaryTypeDisplayName?.text || '',
    types: place.types || [],
    rating: place.rating,
    reviewCount: place.userRatingCount,
    reviews: (place.reviews || []).map((r) => ({
      authorName: r.authorAttribution?.displayName || 'Klient Google',
      rating: r.rating || 5,
      comment: r.text?.text || r.originalText?.text || '',
      createdAt: r.publishTime || new Date().toISOString(),
    })),
  };
}

async function fetchViaPlaywright(targetUrl) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new Error('Playwright nie jest zainstalowany lub niedostępny.');
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ locale: 'pl-PL' });
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // Dismiss Google cookie consent if present
    for (const label of ['Zaakceptuj wszystko', 'Odrzuć wszystko', 'Accept all']) {
      const btn = page.getByRole('button', { name: label }).first();
      if (await btn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await btn.click().catch(() => {});
        await page.waitForTimeout(1500);
        break;
      }
    }

    await page.waitForTimeout(2500);

    const extracted = await page.evaluate(() => {
      const getText = (sel) => document.querySelector(sel)?.textContent?.trim() || '';
      const h1 = getText('h1');
      const addrBtn = document.querySelector('button[data-item-id="address"]');
      const phoneBtn = document.querySelector('button[data-item-id^="phone:"]');
      const webLink = document.querySelector('a[data-item-id="authority"]');
      const catBtn = document.querySelector('button[jsaction*="category"]');
      const ratingEl = document.querySelector('div[role="img"][aria-label*="gwiazd"]');
      const reviewEls = Array.from(document.querySelectorAll('div[data-review-id]')).slice(0, 10);

      const reviews = reviewEls.map((el) => {
        const author = el.querySelector('.d4r55')?.textContent?.trim() || 'Klient Google';
        const text = el.querySelector('.wiI7pd')?.textContent?.trim() || '';
        const starsLabel = el.querySelector('span[role="img"]')?.getAttribute('aria-label') || '';
        const starMatch = starsLabel.match(/([1-5])/);
        return {
          authorName: author,
          rating: starMatch ? Number.parseInt(starMatch[1], 10) : 5,
          comment: text,
        };
      }).filter((r) => r.comment.length > 0 || r.authorName !== 'Klient Google');

      return {
        businessName: h1,
        name: h1,
        formattedAddress: addrBtn?.textContent?.replace(/^[^\p{L}\p{N}]+/u, '').trim() || '',
        phone: phoneBtn?.textContent?.replace(/^[^\d+]+/, '').trim() || '',
        website: webLink?.getAttribute('href') || '',
        categoryHint: catBtn?.textContent?.trim() || '',
        ratingLabel: ratingEl?.getAttribute('aria-label') || '',
        reviews,
      };
    });

    if (!extracted.businessName) {
      return null;
    }

    return {
      ...extracted,
      sourceUrl: page.url(),
    };
  } finally {
    await browser.close();
  }
}

function mapToSupabasePayload(raw, opts) {
  const businessName = String(raw.businessName || raw.name || '').trim();
  if (!businessName) {
    throw new Error('Brak nazwy firmy w danych wejściowych.');
  }

  const slug = slugify(businessName) || 'firma';
  const hash = crypto
    .createHash('sha1')
    .update(`${businessName}|${raw.phone || ''}|${raw.formattedAddress || ''}`)
    .digest('hex')
    .slice(0, 6);
  const providerId = raw.id || `sp_g_${slug.slice(0, 28)}_${hash}`;

  const parsedAddr = raw.street
    ? { street: raw.street, city: raw.city || 'Mińsk Mazowiecki' }
    : extractStreetAndCity(raw.formattedAddress || raw.address || '');

  const detected = detectCategory(raw);
  const categoryId = opts.category || raw.categoryId || detected.categoryId;

  const tags = Array.isArray(raw.tags) && raw.tags.length > 0
    ? raw.tags.slice(0, 6)
    : CATEGORY_DEFAULT_TAGS[categoryId] || [];

  const descriptionParts = [];
  if (raw.description) {
    descriptionParts.push(raw.description.trim());
  } else {
    descriptionParts.push(
      `${businessName} — lokalna firma usługowa w miejscowości ${parsedAddr.city} (ul. ${parsedAddr.street}).`,
    );
  }
  if (raw.categoryHint && !descriptionParts[0].toLowerCase().includes(raw.categoryHint.toLowerCase())) {
    descriptionParts.push(`Specjalizacja: ${raw.categoryHint}.`);
  }
  if (raw.website) {
    descriptionParts.push(`Strona WWW: ${raw.website}`);
  }

  const nowIso = new Date().toISOString();

  const provider = {
    id: providerId,
    name: String(raw.ownerName || raw.name || businessName).trim(),
    business_name: businessName,
    category_id: categoryId,
    tags,
    street: parsedAddr.street,
    city: parsedAddr.city,
    avatar_seed: raw.avatarSeed || slug,
    logo_url: raw.logoUrl || null,
    description: descriptionParts.join(' '),
    phone: String(raw.phone || 'Brak numeru').trim(),
    years_experience: Number.isFinite(raw.yearsExperience) ? raw.yearsExperience : 5,
    verified_by_admin: opts.status === 'verified',
    status: opts.status,
    promoted: Boolean(raw.promoted),
    portfolio: Array.isArray(raw.portfolio) ? raw.portfolio : [],
    created_at: nowIso,
  };

  const reviews = (Array.isArray(raw.reviews) ? raw.reviews : [])
    .slice(0, opts.maxReviews)
    .map((rev, idx) => {
      const authorName = String(rev.authorName || rev.author_name || 'Klient Google').trim();
      const rating = Math.min(5, Math.max(1, Math.round(Number(rev.rating) || 5)));
      const comment = String(rev.comment || rev.text || '').trim() || 'Ocena wystawiona w wizytówce Google.';
      const revHash = crypto
        .createHash('sha1')
        .update(`${providerId}|${authorName}|${comment}|${idx}`)
        .digest('hex')
        .slice(0, 8);
      return {
        id: `sr_g_${revHash}`,
        provider_id: providerId,
        author_name: authorName,
        author_street: rev.authorStreet || 'Opinia z Google',
        author_seed: slugify(`${authorName}-google`) || `google-${idx}`,
        rating,
        comment,
        service_tag: rev.serviceTag || raw.categoryHint || null,
        created_at: rev.createdAt || nowIso,
      };
    });

  return {
    provider,
    reviews,
    meta: {
      detectedCategory: detected.categoryId,
      detectionConfidence: detected.confidence,
      publicUrl: `https://mojminsk.app/uslugi/${slug}-${providerId}`,
      sourceUrl: raw.sourceUrl || opts.url || null,
    },
  };
}

async function saveToSupabase(payload) {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const apiKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    '';

  if (!supabaseUrl || !apiKey) {
    throw new Error(
      'Brak konfiguracji Supabase (ustaw VITE_SUPABASE_URL oraz SUPABASE_SERVICE_ROLE_KEY lub VITE_SUPABASE_ANON_KEY w .env).',
    );
  }

  const headers = {
    'Content-Type': 'application/json',
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
    Prefer: 'resolution=merge-duplicates,return=minimal',
  };

  const provRes = await fetch(`${supabaseUrl}/rest/v1/service_providers?on_conflict=id`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload.provider),
  });

  if (!provRes.ok) {
    const err = await provRes.text();
    throw new Error(`Błąd zapisu service_providers (${provRes.status}): ${err}`);
  }

  if (payload.reviews.length > 0) {
    const revRes = await fetch(`${supabaseUrl}/rest/v1/service_reviews?on_conflict=id`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload.reviews),
    });
    if (!revRes.ok) {
      const err = await revRes.text();
      throw new Error(`Błąd zapisu service_reviews (${revRes.status}): ${err}`);
    }
  }
}

async function main() {
  loadDotEnv();
  const opts = parseArgs(process.argv.slice(2));

  let raw = null;

  if (opts.jsonPath) {
    const fileContent = fs.readFileSync(path.resolve(opts.jsonPath), 'utf8');
    raw = JSON.parse(fileContent);
  } else if (opts.url) {
    const resolvedUrl = await resolveGoogleUrl(opts.url);
    const apiKey = process.env.GOOGLE_PLACES_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '';
    const query = extractQueryFromGoogleUrl(resolvedUrl) || opts.url;

    if (apiKey && !apiKey.startsWith('your_')) {
      console.error(`[1/2] Próba pobrania przez Google Places API dla: ${query}`);
      raw = await fetchViaPlacesApi(query, apiKey).catch((err) => {
        console.error(`Places API nie powiodło się: ${err.message}`);
        return null;
      });
    }

    if (!raw) {
      console.error(`[2/2] Próba pobrania przez Playwright: ${resolvedUrl}`);
      raw = await fetchViaPlaywright(resolvedUrl).catch((err) => {
        console.error(`Playwright nie powiódł się: ${err.message}`);
        return null;
      });
    }

    if (!raw) {
      console.error(
        JSON.stringify(
          {
            error: 'Nie udało się automatycznie pobrać danych wizytówki Google.',
            resolvedUrl,
            hint: 'Przekaż dane firmy przez flagę --json <plik.json> lub dodaj GOOGLE_PLACES_API_KEY w .env.',
          },
          null,
          2,
        ),
      );
      process.exit(1);
    }
  } else {
    console.error('Użycie: node scripts/import-google-business.mjs "<url>" [--dry-run|--publish] [--json <file>] [--category <id>]');
    process.exit(1);
  }

  const payload = mapToSupabasePayload(raw, opts);

  if (opts.outPath) {
    fs.writeFileSync(path.resolve(opts.outPath), JSON.stringify(payload, null, 2), 'utf8');
  }

  if (opts.dryRun) {
    console.log(JSON.stringify({ mode: 'dry-run', ...payload }, null, 2));
    return;
  }

  await saveToSupabase(payload);
  console.log(
    JSON.stringify(
      {
        mode: 'published',
        id: payload.provider.id,
        business_name: payload.provider.business_name,
        category_id: payload.provider.category_id,
        status: payload.provider.status,
        reviews_inserted: payload.reviews.length,
        publicUrl: payload.meta.publicUrl,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
