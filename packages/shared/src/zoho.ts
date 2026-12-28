/**
 * What the form for Zoho Mail and the server both need to know. Zoho keeps each customer in one region, with
 * addresses of its own for signing in, for mail and for the console where a person makes a client.
 */

/** What Dusk may do in the mailbox: read it, and send the one reply that the person confirms. */
export const ZOHO_RIGHTS = ['ZohoMail.accounts.READ', 'ZohoMail.folders.READ', 'ZohoMail.messages.READ', 'ZohoMail.messages.CREATE'] as const;

/** The regions, by where the person opens Zoho Mail. No request goes to any address that is not made from one of these. */
export const ZOHO_REGIONS = [
  'zoho.com', 'zoho.eu', 'zoho.in', 'zoho.com.au', 'zoho.jp', 'zoho.uk', 'zoho.sa', 'zoho.ae', 'zoho.sg', 'zohocloud.ca',
] as const;
export type ZohoRegion = (typeof ZOHO_REGIONS)[number];

export const isZohoRegion = (value: unknown): value is ZohoRegion => (ZOHO_REGIONS as readonly unknown[]).includes(value);

/** Where a person of this region makes a Self Client. */
export const zohoConsole = (region: ZohoRegion): string => `https://api-console.${region}/`;
