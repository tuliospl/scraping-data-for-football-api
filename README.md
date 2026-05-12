# scraping-data-for-football-api

Scraper Node.js para extrair dados de jogadores por pais, competicao e time.

As URLs, cookies, seletores e padroes especificos da fonte ficam fora do repositorio, no arquivo `.env`.

## Instalar

```bash
npm install
```

## Configurar

Crie um `.env` local a partir do exemplo:

```bash
cp .env.example .env
```

Preencha no `.env`:

```env
SOURCE_BASE_URL="https://..."
SOURCE_COUNTRIES_URL="https://..."
SOURCE_COOKIE="cookie_name=value; another_cookie=value"
SOURCE_USER_AGENT="Mozilla/5.0 ..."
CHROME_CDP_URL="http://127.0.0.1:9222"
```

Os seletores e padroes de URL tambem ficam no `.env`; eles nao devem ser commitados.

## Rodar

Por nome/codigo de pais, quando `SOURCE_COUNTRIES_URL` estiver configurado:

```bash
npm run scrape -- --countries Brazil,England --out data
```

Por URL direta:

```bash
npm run scrape -- "https://..." --out data
```

Com Chrome CDP:

```bash
npm run scrape -- "https://..." --out data --chrome-cdp "$CHROME_CDP_URL"
```

Opcoes uteis:

```bash
npm run scrape -- --countries Brazil --max-competitions 1 --max-teams 2
npm run scrape -- --countries Brazil --delay-ms 8000
npm run scrape -- --countries Brazil --include-cups
```

## Saida

```text
data/
  <pais>/
    <competicao>/
      <time>/
        players.json
```

Cada arquivo contem metadados do pais, competicao e time, alem da lista de jogadores agrupada por tabelas configuradas em `SOURCE_PLAYER_TABLE_MAP`.

## Seguranca

Arquivos locais com variaveis, cookies e dados raspados estao no `.gitignore`.

Antes de commitar, confira:

```bash
git status --short
```
