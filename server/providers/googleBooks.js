// Google Books: primary provider for books. An API key is optional
// (GOOGLE_BOOKS_API_KEY) but raises quota.
const config = require('../config');
const { request } = require('../http');

async function search(query) {
  const key = config.googleBooks.apiKey ? `&key=${encodeURIComponent(config.googleBooks.apiKey)}` : '';
  const json = await request('Google Books', `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=8&printType=books${key}`);
  return (json.items || []).map(entry => {
    const v = entry.volumeInfo || {};
    const isbn = (v.industryIdentifiers || []).find(i => i.type === 'ISBN_13') || (v.industryIdentifiers || [])[0];
    return {
      provider: 'Google Books',
      externalId: entry.id,
      category: 'Book',
      title: v.title ? v.title + (v.subtitle ? `: ${v.subtitle}` : '') : 'Untitled',
      originalTitle: '',
      description: (v.description || '').replace(/<[^>]+>/g, '').trim(),
      total: v.pageCount || 0,
      epLength: null,
      seriesStatus: 'finished',
      image: (v.imageLinks?.extraLarge || v.imageLinks?.large || v.imageLinks?.medium || v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail || '').replace('http://', 'https://'),
      tags: (v.categories || []).slice(0, 4),
      year: v.publishedDate ? v.publishedDate.substring(0, 4) : '',
      subtitle: (v.authors || []).join(', ') + (v.publisher ? ` · ${v.publisher}` : ''),
      score: v.averageRating || null,
      isbn: isbn ? isbn.identifier : '',
      url: v.infoLink || ''
    };
  });
}

module.exports = { search };
