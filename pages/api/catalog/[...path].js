import app from '../../../server.js';

export const config = { api: { bodyParser: false, externalResolver: true, responseLimit: false }, maxDuration: 60 };

export default function catalog(req, res) {
  const allowed = ['config/providers', 'books/suggestions', 'search', 'search/stream'];
  const route = req.query.path.join('/');
  if (!allowed.includes(route)) return res.status(404).end();
  const params = new URL(req.url, 'http://localhost').searchParams;
  params.delete('path');
  req.url = '/api/' + route + '?' + params;
  return app(req, res);
}
