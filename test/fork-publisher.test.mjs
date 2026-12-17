// Fork: the publisher lists of radio play series (Holysoft shop page, Contendo feed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseContendo, parseHolysoft, publisherOf } from '../src/publisher.mjs';

test('only https links to Holysoft and Contendo are read', () => {
  assert.equal(publisherOf('https://shop.holysoft.de/serien/dark-mysteries-132/'), 'holysoft');
  assert.equal(publisherOf('https://contendomedia.de/'), 'contendo');
  assert.equal(publisherOf('http://contendomedia.de/'), null);
  assert.equal(publisherOf('https://evil.example/shop.holysoft.de'), null);
  assert.equal(publisherOf('kein link'), null);
});

test('Holysoft: the series own products with number, title and a coming date; other rows and specials out', () => {
  const item = (slug, alt, foot = '') => `<div id="pr_1" class="product_list_cont"><a href="produkte/${slug}/"><img alt="${alt}"></a>${foot}</div>`;
  const html = item('dark-mysteries-25-boese-streiche-1580', 'Böse Streiche')
    + item('dark-mysteries-specials-1-x-1600', 'Special')
    // a row loaded later, JSON-escaped
    + JSON.stringify(item('dark-mysteries-27-neu-1610', 'Neu', '<div>Geplante Veröffentlichung ab: 01.01.2027</div>')).slice(1, -1)
    + item('cyberdetective-3-x-90', 'Andere Serie');
  assert.deepEqual(parseHolysoft(html, 'https://shop.holysoft.de/serien/dark-mysteries-132/'), [
    { n: '25', title: 'Böse Streiche', date: null },
    { n: '27', title: 'Neu', date: '2027-01-01' },
  ]);
});

test('Contendo: episodes with their release date, boxes of ten left out', () => {
  const xml = ['Mord ist ihr Leben Folge 14 &#8211; Shoppen bis zum Umfallen (VÖ 18. Dezember 2026)',
    'Mord ist ihr Leben Folge 10 &#8211; Mord auf dem Stundenplan (VÖ 15. März 2024)',
    'Murder Tales Folge 11 &#8211; 20', 'Mord ist ihr Leben Staffel 3']
    .map((t) => `<item><title>${t}</title></item>`).join('');
  assert.deepEqual(parseContendo(xml, 'Mord ist ihr Leben'), [
    { n: '14', title: 'Shoppen bis zum Umfallen', date: '2026-12-18' },
    { n: '10', title: 'Mord auf dem Stundenplan', date: '2024-03-15' },
  ]);
});
