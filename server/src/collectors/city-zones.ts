/** Times with the name of a city behind them, such as "18:30 Istanbul", are exact wherever Dusk runs. */

/** Large cities and countries without a zone of their own name, and new names of places that a runtime knows by an old one. */
const MORE: Record<string, string> = {
  'Africa/Cairo': 'Egypt',
  'Africa/Johannesburg': 'Cape Town, Durban, Pretoria, South Africa',
  'Africa/Lagos': 'Abuja, Nigeria',
  'Africa/Nairobi': 'Kenya',
  'America/Chicago': 'Austin, Dallas, Houston, Minneapolis, Nashville, New Orleans, San Antonio',
  'America/Denver': 'Salt Lake City',
  'America/Edmonton': 'Calgary',
  'America/Los_Angeles': 'LA, Las Vegas, Oakland, Sacramento, San Diego, San Francisco, Seattle, SF',
  'America/New_York': 'Atlanta, Boston, Brooklyn, Miami, NYC, Orlando, Philadelphia, Pittsburgh, Washington, Washington DC',
  'America/Sao_Paulo': 'Rio de Janeiro, São Paulo',
  'America/Toronto': 'Montreal, Ottawa',
  'Asia/Bangkok': 'Chiang Mai, Phuket, Thailand',
  'Asia/Dubai': 'Abu Dhabi, Sharjah, UAE',
  'Asia/Jerusalem': 'Haifa, Israel, Tel Aviv',
  'Asia/Karachi': 'Faisalabad, Islamabad, Lahore, Multan, Pakistan, Peshawar, Quetta, Rawalpindi',
  'Asia/Kathmandu': 'Kathmandu, Nepal',
  'Asia/Kolkata': 'Ahmedabad, Bangalore, Bengaluru, Chennai, Delhi, India, Jaipur, Kolkata, Mumbai, New Delhi, Pune',
  'Asia/Makassar': 'Bali, Denpasar',
  'Asia/Manila': 'Cebu, Philippines',
  'Asia/Qatar': 'Doha',
  'Asia/Riyadh': 'Jeddah, Saudi Arabia',
  'Asia/Saigon': 'Hanoi, Ho Chi Minh City, Vietnam',
  'Asia/Seoul': 'Busan, Korea, South Korea',
  'Asia/Shanghai': 'Beijing, Chengdu, China, Guangzhou, Hangzhou, Shenzhen',
  'Asia/Tokyo': 'Japan, Kyoto, Osaka',
  'Asia/Yangon': 'Yangon',
  'Australia/Sydney': 'Canberra',
  'Europe/Amsterdam': 'Eindhoven, Netherlands, Rotterdam, The Hague, Utrecht',
  'Europe/Athens': 'Greece, Thessaloniki',
  'Europe/Berlin': 'Cologne, Düsseldorf, Frankfurt, Germany, Hamburg, Köln, Leipzig, Munich, München, Stuttgart',
  'Europe/Brussels': 'Antwerp, Belgium, Ghent',
  'Europe/Dublin': 'Ireland',
  'Europe/Istanbul': 'Ankara, Antalya, Izmir, Turkey',
  'Europe/Kiev': 'Kyiv, Lviv, Odesa, Ukraine',
  'Europe/Lisbon': 'Porto',
  'Europe/London': 'Britain, Edinburgh, England, Glasgow, Liverpool, Manchester, Scotland, UK',
  'Europe/Madrid': 'Barcelona, Malaga, Seville, Spain, Valencia',
  'Europe/Moscow': 'Saint Petersburg',
  'Europe/Oslo': 'Bergen, Norway',
  'Europe/Paris': 'Bordeaux, France, Lyon, Marseille, Toulouse',
  'Europe/Rome': 'Italy, Milan, Naples, Turin, Venice',
  'Europe/Stockholm': 'Gothenburg, Sweden',
  'Europe/Vienna': 'Austria, Graz, Salzburg, Wien',
  'Europe/Warsaw': 'Gdansk, Krakow, Poland, Wroclaw',
  'Europe/Zurich': 'Basel, Bern, Geneva, Switzerland, Zürich',
  'Pacific/Auckland': 'Christchurch, New Zealand, Wellington',
};
/** Names that are words or the names of people as well. They count with "in" or "time" only: "18:00 Stanley time". */
const NAMESAKES = new Set((
  'Austin, Beulah, Canary, Casey, Center, Chatham, Christmas, Creston, Davis, Dawson, Easter, Jersey, Knox, Marengo, Midway, Nome, ' +
  'Norfolk, Oral, Palmer, Petersburg, Regina, Resolute, Samara, Sofia, Stanley, Swift Current, Troll, Vincennes, Wake, Wallis, Washington'
).split(', '));

const ZONES = new Map<string, string>([
  ...Intl.supportedValuesOf('timeZone').map((zone) => [zone.slice(zone.lastIndexOf('/') + 1).replaceAll('_', ' '), zone] as const),
  ...Object.entries(MORE).flatMap(([zone, names]) => names.split(', ').map((name) => [name, zone] as const)),
]);
const BY_NAME = new Map([...ZONES].map(([name, zone]) => [name.toLowerCase(), zone]));

// The longest name first, so that "Washington DC" is not "Washington".
const names = [...ZONES.keys()].sort((a, b) => b.length - a.length);
const oneOf = (list: string[]) => `(?:${list.join('|')})`;
/** Nothing that the city does follows: "18:00 Berlin" and "18:00 Berlin or later", but not "18:00 Berlin needs it". */
const ENDS = String.raw`(?=[*_\x60)\]]*(?:\s*(?:$|[\n.,;:!?)(\u2013\u2014-])|\s+(?:today|tonight|tomorrow|on|and|or|if|so|at|to|sharp|latest|for|please|then|unless|with|when|because|before|until|till|but|as|by|via|this|next|every|each)\b))`;

/** The name of a city as it stands behind a time, for a search that tells small letters from capitals. */
export const CITY = [
  String.raw`in\s+${oneOf(names)}(?:\s+time)?`,
  String.raw`${oneOf(names)}\s+time`,
  String.raw`${oneOf(names.map((name) => name.toLowerCase()))}\s+time`,
  oneOf(names.filter((name) => !NAMESAKES.has(name))) + ENDS,
].join('|');

/** The zone of a name that `CITY` found, or null. */
export const zoneOfCity = (found: string): string | null =>
  BY_NAME.get(found.replace(/^in\s+|\s+time$/g, '').replace(/\s+/g, ' ').toLowerCase()) ?? null;
