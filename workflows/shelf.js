import { getWritable, sleep } from 'workflow';

async function checkBook(book) {
  'use step';
  const { shelfProviders } = await import('../server.js');
  const { classifyTitle, shelfLookupTitle } = await import('../public/shelf-model.js');
  const providers = await shelfProviders(shelfLookupTitle(book));
  const result = classifyTitle(book, providers);
  for (const field of ['entry', 'paid']) {
    if (!result[field]) continue;
    const { provider, book: copy, route } = result[field];
    const { providerName, providerId, searchURL, isExternalProvider } = provider;
    const { title, author, isbn, localLibraryName, subscriptionPlanLabels, coverImageURL, detailURL } = copy;
    result[field] = {
      provider: { providerName, providerId, searchURL, isExternalProvider },
      book: { title, author, isbn, localLibraryName, subscriptionPlanLabels, coverImageURL, detailURL }, route
    };
  }
  const snapshot = { ...result, searchedAt: new Date().toISOString(), background: true };
  const writer = getWritable({ namespace: 'availability' }).getWriter();
  try { await writer.write(snapshot); } finally { writer.releaseLock(); }
  return snapshot;
}

export async function trackBook(book, alreadyChecked) {
  'use workflow';
  if (alreadyChecked === true) await sleep('24h');
  else if (typeof alreadyChecked === 'number') await sleep(new Date(alreadyChecked));
  while (true) {
    const snapshot = await checkBook(book);
    if (snapshot.category === 'now' || snapshot.category === 'mutual') return snapshot;
    await sleep('24h');
  }
}
