/** Where everything is, and the words of the listing. */
import fs from 'node:fs';
import path from 'node:path';
import { APP, CODE } from '../../lib/product.mjs';
import { OUR_LICENSE } from './archive.mjs';
import { SLUG } from './rules.mjs';

export const REPOSITORY = JSON.parse(fs.readFileSync(path.join(CODE, 'package.json'), 'utf8')).repository;
export const [OWNER, NAME] = new URL(REPOSITORY).pathname.slice(1).split('/');
/** The one release that holds all builds. It is marked as a trial, so GitHub never calls it the latest. */
export const TAG = 't3-interface';
export const addressOf = (file) => `${REPOSITORY}/releases/download/${TAG}/${file}`;
export const T3 = 'pingdotgg/t3code';
/** T3 Tools asks for this wherever its interface is handed on under another name. */
export const UNOFFICIAL = `${APP} is unofficial. It is not affiliated with, endorsed by or maintained by T3 Tools, Inc.`;

const PICTURES = path.join(CODE, 'scripts', 't3-builds', 'pictures');
/** What each picture shows, for people who do not see it. */
const SHOWS = {
  'needs-you': `${APP} in the window of T3's desktop app: the requests that wait for the person, and one of them opened with its questions`,
  notice: 'A thread is open in T3, and a notice says that an agent needs an answer',
  dark: `${APP} in T3's window with T3's dark look`,
};

export const WORDS = {
  name: SLUG,
  title: APP,
  tagline: `Everything your agents need from you, in one list inside T3 Code. Unofficial, and it needs a ${APP} that runs.`,
  description: [
    `${UNOFFICIAL} It is T3 Code's own interface, built from its public source, with one more entry in the sidebar.`,
    `You need ${APP} itself: a free program with open source that runs on your computer, next to T3 Code. Without it the entry only tells you how to get it. ${REPOSITORY} says how.`,
    `${APP} reads what your agents wrote and collects what waits for you: questions, approvals and things only you can do, from all your threads and all your linked computers. The entry shows how many there are. When a new one comes, a notice says so, whichever thread you are in. You answer in the list, and the agent goes on. What you settled anywhere is gone everywhere.`,
    `There is a build for each stable version of T3 Code since 0.1.16 and for the newest nightlies. Each one was opened in the real app of that version before it was put here.`,
  ].join('\n\n'),
  tags: ['inbox', 'agents', 'notifications', 'approvals', 'sidebar'],
  highlights: [
    'One list of everything that waits for you, from all threads and linked computers',
    'The number beside the entry goes up and down by itself',
    'A notice when an agent needs you, with a button that leads there',
    'A tried build for every stable version since 0.1.16 and the newest nightlies',
  ],
};

/** The pictures that are in the repository, as the directory wants them. */
export const pictures = () => Object.entries(SHOWS).filter(([name]) => fs.existsSync(path.join(PICTURES, `${name}.webp`)))
  .map(([name, alt]) => ({ src: `https://raw.githubusercontent.com/${OWNER}/${NAME}/main/scripts/t3-builds/pictures/${name}.webp`, alt }));

/** The page in each archive that says what it is. */
export const about = ({ t3, commit, dusk }) => `${APP} inside T3's window

${UNOFFICIAL}

This folder is the interface of T3 Code ${t3}, built from its public source, with one more entry
that opens ${APP}. Use it only with the T3 Code app of exactly that version.

T3 Code's source   https://github.com/${T3}/tree/${commit}
What was added     ${REPOSITORY}/tree/${dusk}/scripts/inside-t3
How it was built   ${REPOSITORY}/tree/${dusk}/scripts/t3-builds

It needs ${APP} itself, which runs on your computer: ${REPOSITORY}

Not in it: T3 Code's 3D models of iPhones and an iPad, for its view of a device. Apple made them, and
T3 Code's list of their sources says that no license to hand them on has been established. T3 Code
shows those devices as every other one: flat, or in the plain shape that it draws itself.

To use it, open View > Use Custom Frontend in T3 Code, give it this folder and press "Trust and Use".
View > Restore Bundled Frontend brings T3 Code's own interface back at any time.

Licenses
  LICENSE-T3-CODE.txt        T3 Code
  ${OUR_LICENSE}           what was added
  third-party-licenses.json  the packages in this interface, with the text of each license
  LICENSE-GNU-3.0.txt        what the license of heic-to (LGPL-3.0) refers to. Its source is in
                             https://www.npmjs.com/package/heic-to
`;
