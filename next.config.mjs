import { withWorkflow } from 'workflow/next';

export default withWorkflow({
  poweredByHeader: false,
  agentRules: false,
  async redirects() {
    return ['/', '/index.html'].map(source => ({
      source, has: [{ type: 'query', key: 'q' }], destination: '/search', permanent: false
    }));
  },
  async rewrites() {
    return { beforeFiles: [
      ...(process.env.LOCAL_RATINGS_PORT ? [{ source: '/api/ratings', destination: 'http://127.0.0.1:' + process.env.LOCAL_RATINGS_PORT + '/api/ratings' }] : []),
      { source: '/', destination: '/shelf.html' },
      { source: '/index.html', destination: '/shelf.html' },
      { source: '/shelf', destination: '/shelf.html' },
      { source: '/search', destination: '/search-page.html' },
      ...['config/providers', 'books/suggestions', 'search', 'search/stream'].map(route => ({
        source: '/api/' + route, destination: '/api/catalog/' + route
      }))
    ] };
  }
});
