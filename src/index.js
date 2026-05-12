import * as cheerio from 'cheerio';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const DEFAULT_OUT_DIR = 'data';
const DEFAULT_DELAY_MS = 6000;

function parseArgs(argv) {
  const options = {
    countries: [],
    outDir: DEFAULT_OUT_DIR,
    delayMs: DEFAULT_DELAY_MS,
    maxCompetitions: Infinity,
    maxTeams: Infinity,
    includeCups: false,
    cookie: process.env.SOURCE_COOKIE ?? null,
    userAgent: process.env.SOURCE_USER_AGENT ?? null,
    chromeCdp: process.env.CHROME_CDP_URL ?? null
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];

    if (arg === '--countries' || arg === '-c') {
      options.countries.push(...splitList(next));
      index += 1;
    } else if (arg === '--out' || arg === '-o') {
      options.outDir = next;
      index += 1;
    } else if (arg === '--delay-ms') {
      options.delayMs = Number(next);
      index += 1;
    } else if (arg === '--max-competitions') {
      options.maxCompetitions = Number(next);
      index += 1;
    } else if (arg === '--max-teams') {
      options.maxTeams = Number(next);
      index += 1;
    } else if (arg === '--include-cups') {
      options.includeCups = true;
    } else if (arg === '--cookie') {
      options.cookie = next;
      index += 1;
    } else if (arg === '--user-agent') {
      options.userAgent = next;
      index += 1;
    } else if (arg === '--chrome-cdp') {
      options.chromeCdp = next;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      options.countries.push(...splitList(arg));
    }
  }

  options.countries = [...new Set(options.countries.filter(Boolean))];
  return options;
}

function splitList(value) {
  if (!value) return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function printHelp() {
  console.log(`
Uso:
  npm run scrape -- --countries Brazil,England
  npm run scrape -- Brazil Argentina --out data/source

Opcoes:
  -c, --countries        Lista de paises por nome, codigo ou URL
  -o, --out              Pasta de saida (padrao: data)
  --delay-ms            Intervalo entre requests (padrao: 6000)
  --max-competitions    Limita competicoes por pais
  --max-teams           Limita times por competicao
  --include-cups        Inclui copas se elas aparecerem na pagina do pais
  --cookie              Cookie validado da fonte (ou use SOURCE_COOKIE)
  --user-agent          User-Agent do mesmo navegador do cookie (ou use SOURCE_USER_AGENT)
  --chrome-cdp          URL CDP do Chrome, ex: http://127.0.0.1:9222
`);
}

async function main() {
  await loadEnvFile();
  const options = parseArgs(process.argv.slice(2));
  validateCookie(options.cookie);

  if (options.help || options.countries.length === 0) {
    printHelp();
    process.exit(options.help ? 0 : 1);
  }

  const source = getSourceConfig();
  const client = createClient(options, source);
  const selectedCountries = await resolveCountries(client, source, options.countries);

  if (selectedCountries.length === 0) {
    throw new Error(`Nenhum pais encontrado para: ${options.countries.join(', ')}`);
  }

  for (const country of selectedCountries) {
    console.log(`\nPais: ${country.name}`);
    const countrySummary = { ...country, competitions: [] };
    const competitions = await getCountryCompetitions(client, source, country, options);
    console.log(`Competicoes masculinas encontradas: ${competitions.length}`);

    for (const competition of competitions.slice(0, options.maxCompetitions)) {
      console.log(`  Competicao: ${competition.name}`);
      const teams = await getCompetitionTeams(client, source, competition);
      console.log(`  Times encontrados: ${teams.length}`);
      const competitionSummary = { ...competition, teams: [] };

      for (const team of teams.slice(0, options.maxTeams)) {
        console.log(`    Time: ${team.name}`);
        const teamData = await getTeamPlayers(client, source, team);
        await saveTeam(options.outDir, country.name, competition.name, team.name, {
          country,
          competition,
          team,
          scrapedAt: new Date().toISOString(),
          players: teamData.players
        });
        competitionSummary.teams.push({
          ...team,
          players: teamData.players.length
        });
      }

      countrySummary.competitions.push(competitionSummary);
    }

    await saveRunSummary(options.outDir, country.name, countrySummary);
  }
}

async function loadEnvFile(filePath = '.env') {
  try {
    const envText = await readFile(filePath, 'utf8');
    for (const line of envText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const separatorIndex = trimmed.indexOf('=');
      if (separatorIndex === -1) continue;

      const key = trimmed.slice(0, separatorIndex).trim();
      const rawValue = trimmed.slice(separatorIndex + 1).trim();
      if (!key || process.env[key] !== undefined) continue;

      process.env[key] = stripEnvQuotes(rawValue);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function stripEnvQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }

  return value;
}

function getSourceConfig() {
  const baseUrl = requiredEnv('SOURCE_BASE_URL');
  const config = {
    baseUrl,
    countriesUrl: process.env.SOURCE_COUNTRIES_URL ?? null,
    countryUrlPattern: envRegExp('SOURCE_COUNTRY_URL_PATTERN'),
    competitionUrlPattern: envRegExp('SOURCE_COMPETITION_URL_PATTERN'),
    teamUrlPattern: envRegExp('SOURCE_TEAM_URL_PATTERN'),
    playerUrlPattern: envRegExp('SOURCE_PLAYER_URL_PATTERN'),
    domesticTableSelector: requiredEnv('SOURCE_DOMESTIC_TABLE_SELECTOR'),
    competitionTableSelector: requiredEnv('SOURCE_COMPETITION_TABLE_SELECTOR'),
    teamSelector: requiredEnv('SOURCE_TEAM_SELECTOR'),
    playerSelector: requiredEnv('SOURCE_PLAYER_SELECTOR'),
    playerTableMap: envJson('SOURCE_PLAYER_TABLE_MAP'),
    countryCodePattern: envRegExp('SOURCE_COUNTRY_CODE_PATTERN'),
    competitionIdPattern: envRegExp('SOURCE_COMPETITION_ID_PATTERN'),
    teamIdPattern: envRegExp('SOURCE_TEAM_ID_PATTERN'),
    playerIdPattern: envRegExp('SOURCE_PLAYER_ID_PATTERN')
  };

  if (Object.keys(config.playerTableMap).length === 0) {
    throw new Error('SOURCE_PLAYER_TABLE_MAP precisa estar configurado no .env.');
  }

  return config;
}

function requiredEnv(key) {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`Variavel obrigatoria ausente no .env: ${key}`);
  }

  return value;
}

function envRegExp(key) {
  const value = requiredEnv(key);
  return new RegExp(value);
}

function envJson(key) {
  const value = requiredEnv(key);
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new Error(`${key} precisa ser um JSON valido: ${error.message}`);
  }
}

function validateCookie(cookie) {
  if (!cookie) return;

  const invalidParts = cookie
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => !part.includes('='));

  if (invalidParts.length > 0) {
    throw new Error(
      'SOURCE_COOKIE precisa estar no formato "nome=valor; outro_nome=outro_valor". ' +
      'Voce provavelmente colou apenas o valor do cookie.'
    );
  }
}

function createClient(options, source) {
  let lastRequestAt = 0;
  const chromeClient = options.chromeCdp ? createChromeCdpClient(options.chromeCdp) : null;

  return {
    async fetchHtml(url) {
      const elapsed = Date.now() - lastRequestAt;
      if (lastRequestAt > 0 && elapsed < options.delayMs) {
        await wait(options.delayMs - elapsed);
      }

      const absoluteUrl = toAbsoluteUrl(source, url);
      lastRequestAt = Date.now();

      if (chromeClient) {
        return chromeClient.fetchHtml(absoluteUrl);
      }

      const headers = {
        'user-agent': options.userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        referer: source.baseUrl
      };
      if (options.cookie) {
        headers.cookie = options.cookie;
      }

      const response = await fetch(absoluteUrl, {
        headers
      });

      if (!response.ok) {
        throw new Error(
          `Falha ao buscar ${absoluteUrl}: HTTP ${response.status}. ` +
          'A fonte pode bloquear automacao; tente aumentar --delay-ms, usar SOURCE_COOKIE ou usar --chrome-cdp.'
        );
      }

      return response.text();
    }
  };
}

function createChromeCdpClient(cdpUrl) {
  const baseUrl = cdpUrl.replace(/\/$/, '');
  let nextId = 1;

  return {
    async fetchHtml(url) {
      const target = await cdpFetchJson(`${baseUrl}/json/new`, {
        method: 'PUT'
      });

      if (!target.webSocketDebuggerUrl) {
        throw new Error(`Chrome CDP nao retornou webSocketDebuggerUrl para ${url}`);
      }

      const socket = new WebSocket(target.webSocketDebuggerUrl);
      const pending = new Map();

      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });

      socket.addEventListener('message', (event) => {
        const payload = JSON.parse(event.data);
        if (!payload.id || !pending.has(payload.id)) return;

        const { resolve, reject } = pending.get(payload.id);
        pending.delete(payload.id);

        if (payload.error) {
          reject(new Error(payload.error.message));
        } else {
          resolve(payload.result);
        }
      });

      const send = (method, params = {}) => {
        const id = nextId;
        nextId += 1;

        socket.send(JSON.stringify({ id, method, params }));
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
        });
      };

      try {
        await send('Page.enable');
        await send('Page.navigate', { url });
        await waitForChromePage(send);
        const htmlResult = await send('Runtime.evaluate', {
          expression: 'document.documentElement.outerHTML',
          returnByValue: true
        });

        return htmlResult.result.value;
      } finally {
        socket.close();
        await cdpFetchJson(`${baseUrl}/json/close/${target.id}`).catch(() => null);
      }
    }
  };
}

async function waitForChromePage(send) {
  const timeoutAt = Date.now() + 45000;

  while (Date.now() < timeoutAt) {
    const result = await send('Runtime.evaluate', {
      expression: 'document.readyState',
      returnByValue: true
    });

    if (result.result.value === 'complete') {
      const challenge = await send('Runtime.evaluate', {
        expression: 'document.querySelector("title")?.innerText || ""',
        returnByValue: true
      });
      const title = challenge.result.value ?? '';
      if (!/just a moment|attention required/i.test(title)) return;
    }

    await wait(1000);
  }

  throw new Error('Timeout aguardando Chrome carregar a pagina. Confira se o desafio Cloudflare foi resolvido no navegador.');
}

async function cdpFetchJson(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error(`Falha ao chamar Chrome CDP ${url}: HTTP ${response.status}`);
  }

  return response.json();
}

async function getCountries(client, source) {
  if (!source.countriesUrl) {
    throw new Error('SOURCE_COUNTRIES_URL precisa estar no .env para buscar paises por nome.');
  }

  const html = await client.fetchHtml(source.countriesUrl);
  const $ = loadSourceHtml(html);
  const countries = [];

  $('a').each((_, element) => {
    const href = $(element).attr('href');
    const name = cleanText($(element).text());
    if (!name || !href) return;
    if (!source.countryUrlPattern.test(href)) return;

    countries.push({
      name,
      url: toAbsoluteUrl(source, href),
      slug: normalizeKey(name),
      code: extractByPattern(href, source.countryCodePattern)
    });
  });

  return dedupeBy(countries, (country) => country.url);
}

async function resolveCountries(client, source, inputCountries) {
  const directCountries = inputCountries.filter((input) => input.startsWith('http')).map((input) => ({
    name: inferNameFromUrl(input),
    url: input,
    slug: normalizeKey(inferNameFromUrl(input)),
    code: extractByPattern(input, source.countryCodePattern)
  }));
  const lookupInputs = inputCountries.filter((input) => !input.startsWith('http'));

  if (lookupInputs.length === 0) {
    return directCountries;
  }

  const countries = await getCountries(client, source);
  const resolvedCountries = lookupInputs.map((input) => {
    if (input.startsWith('http')) {
      return {
        name: inferNameFromUrl(input),
        url: input,
        slug: normalizeKey(inferNameFromUrl(input)),
        code: extractByPattern(input, source.countryCodePattern)
      };
    }

    const key = normalizeKey(input);
    const upper = input.toUpperCase();
    return countries.find((country) => country.slug === key || country.code === upper)
      ?? countries.find((country) => country.slug.includes(key));
  }).filter(Boolean);

  return dedupeBy([...directCountries, ...resolvedCountries], (country) => country.url);
}

async function getCountryCompetitions(client, source, country, options) {
  const html = await client.fetchHtml(country.url);
  const $ = loadSourceHtml(html);
  const domesticCompetitions = getDomesticLeagueCompetitions($, source, country);

  if (domesticCompetitions.length > 0) {
    return options.includeCups
      ? domesticCompetitions
      : domesticCompetitions.filter((competition) => !isLikelyCup(competition.name));
  }

  const competitions = [];

  $(source.competitionTableSelector).find('a').each((_, element) => {
    const href = $(element).attr('href');
    const name = cleanText($(element).text());
    if (!href || !name || !source.competitionUrlPattern.test(href)) return;
    if (isFemaleCompetition(name, href)) return;
    if (!options.includeCups && isLikelyCup(name)) return;

    const rowText = cleanText($(element).closest('tr').text());
    if (isFemaleCompetition(rowText, href)) return;

    competitions.push({
      name: stripStatsSuffix(name),
      url: toAbsoluteUrl(source, href),
      country: country.name,
      id: extractByPattern(href, source.competitionIdPattern)
    });
  });

  return dedupeBy(competitions, (competition) => competition.id ?? competition.url);
}

function getDomesticLeagueCompetitions($, source, country) {
  const competitions = [];
  const table = $(source.domesticTableSelector).first();
  if (table.length === 0) return competitions;

  table.find('tbody tr').each((_, row) => {
    const cells = $(row).find('th, td');
    const rowText = cleanText($(row).text());
    const gender = cleanText(
      $(row).find('[data-stat="gender"]').text() ||
      cells.eq(1).text()
    );
    if (gender !== 'M') return;
    if (isFemaleCompetition(rowText, '')) return;

    const nameLink = $(row).find('a').filter((__, link) => {
      return !source.competitionUrlPattern.test($(link).attr('href') ?? '');
    }).first();
    const statsLinks = $(row).find('a').filter((__, link) => {
      const href = $(link).attr('href') ?? '';
      return source.competitionUrlPattern.test(href);
    });
    const currentStatsLink = statsLinks.last();
    const href = currentStatsLink.attr('href');
    const name = cleanText(nameLink.text() || cells.eq(0).text());
    if (!href || !name) return;

    competitions.push({
      name: stripStatsSuffix(name),
      url: toAbsoluteUrl(source, href),
      country: country.name,
      id: extractByPattern(href, source.competitionIdPattern)
    });
  });

  return dedupeBy(competitions, (competition) => competition.id ?? competition.url);
}

async function getCompetitionTeams(client, source, competition) {
  const html = await client.fetchHtml(competition.url);
  const $ = loadSourceHtml(html);
  const teams = [];

  $('table').each((_, table) => {
    const tableId = $(table).attr('id') ?? '';
    const caption = cleanText($(table).find('caption').first().text());
    const looksLikeStandings = tableId.includes('results') || /regular season|table|standings/i.test(caption);
    if (!looksLikeStandings) return;

    $(table).find('tbody tr').each((__, row) => {
      const link = $(row).find(source.teamSelector).first();
      const href = link.attr('href');
      const name = cleanText(link.text());
      if (!href || !name) return;
      teams.push({
        name,
        url: toAbsoluteUrl(source, href),
        competition: competition.name,
        id: extractByPattern(href, source.teamIdPattern)
      });
    });
  });

  if (teams.length === 0) {
    $(source.teamSelector).each((_, element) => {
      const href = $(element).attr('href');
      const name = cleanText($(element).text());
      if (!href || !name) return;
      teams.push({
        name,
        url: toAbsoluteUrl(source, href),
        competition: competition.name,
        id: extractByPattern(href, source.teamIdPattern)
      });
    });
  }

  return dedupeBy(teams, (team) => team.id ?? team.url);
}

async function getTeamPlayers(client, source, team) {
  const html = await client.fetchHtml(team.url);
  const $ = loadSourceHtml(html);
  const players = new Map();

  $('table').each((_, table) => {
    const tableId = $(table).attr('id') ?? '';
    const tableKey = resolveTableKey(source, tableId);
    if (!tableKey) return;

    $(table).find('tbody tr').each((__, row) => {
      if ($(row).hasClass('thead')) return;
      const playerCell = $(row).find(source.playerSelector).first();
      const playerName = cleanText(playerCell.text());
      if (!playerName || playerName === 'Player') return;

      const playerLink = playerCell.find('a').filter((__, link) => {
        return source.playerUrlPattern.test($(link).attr('href') ?? '');
      }).first().attr('href') ?? null;
      const playerId = playerLink ? extractByPattern(playerLink, source.playerIdPattern) : normalizeKey(playerName);
      const existing = players.get(playerId) ?? {
        id: playerId,
        name: playerName,
        url: playerLink ? toAbsoluteUrl(source, playerLink) : null,
        stats: {}
      };

      const rowStats = extractRowStats($, source, row);
      existing.stats[tableKey] = rowStats;
      players.set(playerId, existing);
    });
  });

  return { players: [...players.values()] };
}

function extractRowStats($, source, row) {
  const stats = {};
  $(row).find('th[data-stat], td[data-stat]').each((_, cell) => {
    const key = $(cell).attr('data-stat');
    if (!key || key === 'matches') return;

    const link = $(cell).find('a').first();
    const value = cleanText($(cell).text());
    stats[key] = value;

    if (key === 'player' && link.attr('href')) {
      stats.player_url = toAbsoluteUrl(source, link.attr('href'));
    }
  });

  return stats;
}

function resolveTableKey(source, tableId) {
  const match = Object.keys(source.playerTableMap).find((prefix) => tableId.startsWith(prefix));
  return match ? source.playerTableMap[match] : null;
}

async function saveTeam(outDir, countryName, competitionName, teamName, data) {
  const directory = path.join(
    outDir,
    safePathSegment(countryName),
    safePathSegment(competitionName),
    safePathSegment(teamName)
  );
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'players.json'), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function saveRunSummary(outDir, countryName, data) {
  const directory = path.join(outDir, safePathSegment(countryName));
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'run-summary.json'), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function loadSourceHtml(html) {
  const uncommentedTables = html.replaceAll('<!--', '').replaceAll('-->', '');
  return cheerio.load(uncommentedTables);
}

function isFemaleCompetition(name, href) {
  return /women|women's|womens|female|feminino|feminina/i.test(`${name} ${href}`);
}

function isLikelyCup(name) {
  return /\bcup\b|copa|taca|taça|playoffs?|supercopa|super cup|community shield/i.test(name);
}

function cleanText(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function stripStatsSuffix(name) {
  return name.replace(/\s+Stats$/i, '').trim();
}

function safePathSegment(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim();
}

function normalizeKey(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function toAbsoluteUrl(source, url) {
  return new URL(url, source.baseUrl).toString();
}

function extractByPattern(value, pattern) {
  return value.match(pattern)?.[1] ?? null;
}

function inferNameFromUrl(url) {
  const last = url.split('/').filter(Boolean).at(-1) ?? 'country';
  return last.replace(/-/g, ' ');
}

function dedupeBy(items, getKey) {
  const seen = new Set();
  const result = [];

  for (const item of items) {
    const key = getKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }

  return result;
}

main().catch((error) => {
  console.error(error.stack ?? error.message);
  process.exit(1);
});
