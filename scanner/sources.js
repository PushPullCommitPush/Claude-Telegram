// AI News Scanner - High-quality sources for AGI/autonomous systems research
const https = require('https');
const http = require('http');

// Helper: fetch URL and return text
function fetch(url, options = {}) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const req = proto.get(url, {
      headers: { 'User-Agent': 'TelegramClaudeBot/1.0' },
      ...options
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetch(res.headers.location, options).then(resolve).catch(reject);
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

// Helper: parse XML simply (no dependencies)
function extractXmlTags(xml, tag) {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  const matches = [];
  let match;
  while ((match = regex.exec(xml)) !== null) {
    matches.push(match[1].trim());
  }
  return matches;
}

// Source: ArXiv - autonomous agents, AGI research
async function fetchArxiv() {
  const queries = [
    'autonomous+agent+LLM',
    'self-improving+AI',
    'recursive+self-improvement',
    'AI+agent+reasoning'
  ];
  const items = [];

  for (const q of queries) {
    try {
      const url = `http://export.arxiv.org/api/query?search_query=all:${q}&start=0&max_results=5&sortBy=submittedDate&sortOrder=descending`;
      const xml = await fetch(url);

      const entries = xml.split('<entry>').slice(1);
      for (const entry of entries) {
        const id = (entry.match(/<id>([^<]+)<\/id>/) || [])[1] || '';
        const title = (entry.match(/<title>([^<]+)<\/title>/) || [])[1]?.replace(/\s+/g, ' ').trim() || '';
        const summary = (entry.match(/<summary>([^<]+)<\/summary>/) || [])[1]?.replace(/\s+/g, ' ').trim().slice(0, 500) || '';
        const published = (entry.match(/<published>([^<]+)<\/published>/) || [])[1] || '';

        if (id && title) {
          items.push({
            source: 'arxiv',
            id: id,
            title: title,
            summary: summary,
            url: id,
            date: published.split('T')[0]
          });
        }
      }
    } catch (e) {
      console.error('[Scanner] ArXiv query failed:', q, e.message);
    }
  }

  return items;
}

// Source: Hugging Face - new models (agents, reasoning, code)
async function fetchHuggingFace() {
  const items = [];

  try {
    // Fetch trending/recent models
    const url = 'https://huggingface.co/api/models?sort=lastModified&direction=-1&limit=20&filter=text-generation';
    const json = await fetch(url);
    const models = JSON.parse(json);

    for (const model of models) {
      const tags = (model.tags || []).join(' ').toLowerCase();
      const name = (model.modelId || '').toLowerCase();

      // Filter for agent/reasoning/autonomous related
      if (tags.includes('agent') || tags.includes('reason') || tags.includes('code') ||
          name.includes('agent') || name.includes('coder') || name.includes('reason')) {
        items.push({
          source: 'huggingface',
          id: model.modelId,
          title: model.modelId,
          summary: `Downloads: ${model.downloads || 0}, Likes: ${model.likes || 0}. Tags: ${(model.tags || []).slice(0, 5).join(', ')}`,
          url: `https://huggingface.co/${model.modelId}`,
          date: model.lastModified?.split('T')[0] || ''
        });
      }
    }
  } catch (e) {
    console.error('[Scanner] HuggingFace failed:', e.message);
  }

  return items;
}

// Source: GitHub releases - key agent/AI repos
// Uses atom feeds to avoid API rate limits
async function fetchGitHubReleases() {
  const repos = [
    'Significant-Gravitas/AutoGPT',
    'langchain-ai/langchain',
    'microsoft/autogen',
    'joaomdmoura/crewAI',
    'ollama/ollama'
  ];

  const items = [];

  for (const repo of repos) {
    try {
      // Use atom feed instead of API (no rate limit)
      const url = `https://github.com/${repo}/releases.atom`;
      const xml = await fetch(url);

      const entries = xml.split('<entry>').slice(1, 4); // Latest 3
      for (const entry of entries) {
        const title = (entry.match(/<title>([^<]+)<\/title>/) || [])[1] || '';
        const link = (entry.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
        const updated = (entry.match(/<updated>([^<]+)<\/updated>/) || [])[1] || '';
        const content = (entry.match(/<content[^>]*>([^<]*)<\/content>/) || [])[1] || '';

        if (title && link) {
          items.push({
            source: 'github',
            id: `${repo}@${title}`,
            title: `${repo} ${title}`,
            summary: content.replace(/<[^>]+>/g, '').replace(/&[^;]+;/g, ' ').slice(0, 500).trim(),
            url: link,
            date: updated.split('T')[0]
          });
        }
      }
    } catch (e) {
      console.error('[Scanner] GitHub failed:', repo, e.message);
    }
  }

  return items;
}

// Source: Anthropic Research Blog
async function fetchAnthropicBlog() {
  const items = [];

  try {
    // Anthropic news RSS
    const url = 'https://www.anthropic.com/rss.xml';
    const xml = await fetch(url);

    const entries = xml.split('<item>').slice(1);
    for (const entry of entries.slice(0, 5)) {
      const title = (entry.match(/<title>([^<]+)<\/title>/) || [])[1] || '';
      const link = (entry.match(/<link>([^<]+)<\/link>/) || [])[1] || '';
      const desc = (entry.match(/<description>([\s\S]*?)<\/description>/) || [])[1]?.slice(0, 500) || '';
      const pubDate = (entry.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1] || '';

      if (title && link) {
        items.push({
          source: 'anthropic',
          id: link,
          title: title.replace(/<!\[CDATA\[|\]\]>/g, ''),
          summary: desc.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
          url: link,
          date: pubDate ? new Date(pubDate).toISOString().split('T')[0] : ''
        });
      }
    }
  } catch (e) {
    console.error('[Scanner] Anthropic blog failed:', e.message);
  }

  return items;
}

// Source: OpenAI Blog
async function fetchOpenAIBlog() {
  const items = [];

  try {
    // OpenAI blog RSS
    const url = 'https://openai.com/blog/rss.xml';
    const xml = await fetch(url);

    const entries = xml.split('<item>').slice(1);
    for (const entry of entries.slice(0, 5)) {
      const title = (entry.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
      const link = (entry.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '';
      const desc = (entry.match(/<description>([\s\S]*?)<\/description>/) || [])[1]?.slice(0, 500) || '';
      const pubDate = (entry.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1] || '';

      if (title && link) {
        items.push({
          source: 'openai',
          id: link.trim(),
          title: title.replace(/<!\[CDATA\[|\]\]>/g, '').trim(),
          summary: desc.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').replace(/&[^;]+;/g, ' ').replace(/\s+/g, ' ').trim(),
          url: link.trim(),
          date: pubDate ? new Date(pubDate).toISOString().split('T')[0] : ''
        });
      }
    }
  } catch (e) {
    console.error('[Scanner] OpenAI blog failed:', e.message);
  }

  return items;
}

// Source: Simon Willison's Blog (high signal AI/LLM content)
async function fetchSimonWillison() {
  const items = [];

  try {
    const url = 'https://simonwillison.net/atom/everything/';
    const xml = await fetch(url);

    const entries = xml.split('<entry>').slice(1);
    for (const entry of entries.slice(0, 10)) {
      const title = (entry.match(/<title>([^<]+)<\/title>/) || [])[1] || '';
      const link = (entry.match(/href="([^"]+)"/) || [])[1] || '';
      const summary = (entry.match(/<summary[^>]*>([^<]+)<\/summary>/) || [])[1]?.slice(0, 500) || '';
      const updated = (entry.match(/<updated>([^<]+)<\/updated>/) || [])[1] || '';

      // Filter for AI/LLM/agent related
      const text = (title + ' ' + summary).toLowerCase();
      if (text.includes('llm') || text.includes('ai') || text.includes('claude') ||
          text.includes('gpt') || text.includes('agent') || text.includes('model')) {
        items.push({
          source: 'simonwillison',
          id: link,
          title: title,
          summary: summary.replace(/\s+/g, ' ').trim(),
          url: link,
          date: updated.split('T')[0]
        });
      }
    }
  } catch (e) {
    console.error('[Scanner] Simon Willison failed:', e.message);
  }

  return items;
}

// Main: fetch all sources
async function fetchAllSources() {
  console.log('[Scanner] Fetching all sources...');

  const results = await Promise.allSettled([
    fetchArxiv(),
    fetchHuggingFace(),
    fetchGitHubReleases(),
    fetchAnthropicBlog(),
    fetchOpenAIBlog(),
    fetchSimonWillison()
  ]);

  const allItems = [];
  const sourceNames = ['arxiv', 'huggingface', 'github', 'anthropic', 'openai', 'simonwillison'];

  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      console.log(`[Scanner] ${sourceNames[i]}: ${result.value.length} items`);
      allItems.push(...result.value);
    } else {
      console.error(`[Scanner] ${sourceNames[i]}: failed -`, result.reason.message);
    }
  });

  console.log(`[Scanner] Total: ${allItems.length} items`);
  return allItems;
}

module.exports = {
  fetchAllSources,
  fetchArxiv,
  fetchHuggingFace,
  fetchGitHubReleases,
  fetchAnthropicBlog,
  fetchOpenAIBlog,
  fetchSimonWillison
};
