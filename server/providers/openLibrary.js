// Open Library: fallback for books. No API key required.
const { request } = require('../http');

async function search(query) {
  const json = await request('Open Library', `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=8`);
  return (json.docs || []).map(book => ({
    provider: 'Open Library',
    externalId: book.key || '',
    category: 'Book',
    title: book.title || 'Untitled',
    originalTitle: '',
    description: '',
    total: book.number_of_pages_median || 0,
    epLength: null,
    seriesStatus: 'finished',
    image: book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-L.jpg` : '',
    tags: (book.subject || []).slice(0, 4),
    year: book.first_publish_year || '',
    subtitle: (book.author_name || []).join(', '),
    score: null,
    isbn: (book.isbn || [])[0] || '',
    url: book.key ? `https://openlibrary.org${book.key}` : ''
  }));
}

module.exports = { search };
