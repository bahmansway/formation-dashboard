// Generates KYC answers that always mean the same thing but are worded differently each time.
// Story (same for every batch student): sole director; sells home furniture and outdoor tools
// online through marketplaces; funded by personal savings from years of employment;
// no UK address; trades in UK, Poland, Germany; starts immediately.

const pick = a => a[Math.floor(Math.random() * a.length)];

const RELATIONSHIP = [
  'I am the director of the company',
  'I am the sole director of the company',
  'I am the director and the only shareholder of the company',
  'I will be the director of this company',
  'I am the company director',
  'I am the director and owner of the company',
];

const PURPOSE = {
  opener: ['We will sell', 'The company will sell', 'We plan to sell', 'Our business will sell', 'The company will retail'],
  products: [
    'home furniture and outdoor tools',
    'furniture for the home and tools for outdoor use',
    'home furniture as well as garden and outdoor tools',
    'household furniture and garden and outdoor equipment',
  ],
  channel: [
    'online through marketplaces',
    'online through e-commerce marketplaces such as Amazon',
    'through online marketplaces',
    'online via marketplaces like Amazon and eBay',
  ],
  tail: ['', ' to customers in the UK and Europe', ' to retail customers in the UK, Poland and Germany', ' to private customers'],
};

const FUNDING = [
  'The funding comes from my personal savings, which I built up over years of employment.',
  'Personal savings that I have accumulated from several years of employment. No loans or investors.',
  'I will use my own savings from years of working as an employee. There are no loans or outside investment.',
  'The business is funded from my personal savings earned through years of employment.',
  'Start-up costs will be covered by my personal savings from my years of employment, not by any loan.',
  'My own savings, built up from years of salaried employment, will fund the company.',
];

const ADDRESS_REASON = [
  'We do not have an address in the UK',
  "We don't have a UK address",
  'I live outside the UK and do not have a UK address',
  'The company needs a UK address and we do not have one',
  'We have no office or address in the UK',
];

function purpose() {
  let s = `${pick(PURPOSE.opener)} ${pick(PURPOSE.products)} ${pick(PURPOSE.channel)}${pick(PURPOSE.tail)}.`;
  if (s.length < 50) s = s.replace(/\.$/, ' to customers in the UK and Europe.');
  return s;
}

function generateKyc(settings = {}) {
  return {
    kyc_relationship: pick(RELATIONSHIP),
    kyc_purpose: purpose(),
    kyc_funding: pick(FUNDING),
    kyc_address_reason: pick(ADDRESS_REASON),
    kyc_countries: settings.kyc_countries || 'United Kingdom, Poland, Germany',
    kyc_trading_start: settings.kyc_trading_start || 'Immediately',
  };
}

module.exports = { generateKyc, RELATIONSHIP, PURPOSE, FUNDING, ADDRESS_REASON };
