// Scanner v2 sources (extends v1 sources + Hacker News)
const https = require('https');
const http = require('http');
const base = require('../scanner/sources.js');

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const req = proto.get(url, { headers: { 'User-Agent': 'TelegramClaudeBot/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchJson(res.headers.location).then(resolve).catch(reject);
      }
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy();
      reject(new Error('Timeout'));
    });
  });
}

function isAiRelated(text) {
  const t = (text || '').toLowerCase();
  return (
    t.includes('ai') ||
    t.includes('llm') ||
    t.includes('agent') ||
    t.includes('autonomous') ||
    t.includes('model') ||
    t.includes('claude') ||
    t.includes('gpt') ||
    t.includes('ollama')
  );
}

async function fetchHackerNews() {
  const items = [];
  try {
    const url = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30';
    const data = await fetchJson(url);
    const hits = data.hits || [];
    for (const hit of hits) {
      const title = hit.title || '';
      const url = hit.url || (hit.objectID ? `https://news.ycombinator.com/item?id=${hit.objectID}` : '');
      const summary = hit.story_text || hit._highlightResult?.title?.value || '';
      if (isAiRelated(title + ' ' + summary)) {
        items.push({
          source: 'hackernews',
          id: String(hit.objectID || url || title),
          title: title,
          summary: String(summary).replace(/<[^>]+>/g, '').slice(0, 500).trim(),
          url: url,
          date: hit.created_at ? String(hit.created_at).split('T')[0] : '',
          points: Number(hit.points || 0),
        });
      }
    }
  } catch (e) {
    console.error('[Scanner] Hacker News failed:', e.message);
  }
  return items;
}

async function fetchAllSources() {
  console.log('[Scanner] Fetching all sources (v2)...');
  const baseItems = await base.fetchAllSources();
  const hnItems = await fetchHackerNews();
  const all = [...baseItems, ...hnItems];
  console.log(`[Scanner] Total (v2): ${all.length} items`);
  return all;
}

module.exports = {
  ...base,
  fetchHackerNews,
  fetchAllSources,
};
