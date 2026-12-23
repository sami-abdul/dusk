import { Minus, Plus, SquareTerminal } from 'lucide-react';
import type { FullDiskAccessHelp } from '@dusk/shared/whatsapp';

/*
 * Small drawings of what macOS shows on the way, so a person knows what to look for. The names in
 * them are the ones macOS uses.
 */

type Program = Pick<FullDiskAccessHelp, 'name' | 'kind'>;

const TERMINALS: ReadonlySet<string> = new Set(['Terminal', 'iTerm', 'Warp', 'Ghostty', 'WezTerm', 'Alacritty', 'kitty', 'Hyper', 'Tabby']);

/** macOS draws a program that is no app as a black tile with "exec" in it. */
function ProgramIcon({ name, kind }: Program) {
  if (kind === 'program') return <span className="wa-mac-icon" data-kind="program">exec</span>;
  if (TERMINALS.has(name)) return <span className="wa-mac-icon" data-kind="terminal"><SquareTerminal /></span>;
  return <span className="wa-mac-icon">{name.slice(0, 1).toUpperCase()}</span>;
}

const Other = () => (
  <span className="wa-mac-row" data-other>
    <span className="wa-mac-icon" />
    <span className="wa-mac-line" />
    <span className="wa-mac-switch" />
  </span>
);

/** The list in Full Disk Access: where the plus button is, or how the program's own row looks. */
export function ListDrawing({ program, mark }: { program: Program; mark: 'plus' | 'row' }) {
  return (
    <div
      className="wa-mac"
      role="img"
      aria-label={mark === 'plus' ? 'The list of programs, with the plus button below it' : `The row of ${program.name} in the list, with its switch on`}
    >
      <Other />
      {mark === 'row' ? (
        <span className="wa-mac-row" data-mark>
          <ProgramIcon {...program} />
          <span className="wa-mac-name">{program.name}</span>
          <span className="wa-mac-switch" data-on />
        </span>
      ) : (
        <Other />
      )}
      <span className="wa-mac-bar">
        <span className="wa-mac-tool" data-mark={mark === 'plus' || undefined}><Plus /></span>
        <span className="wa-mac-tool"><Minus /></span>
      </span>
    </div>
  );
}

/** From macOS 27.3 the button that goes on is the gray one, and the blue one leads elsewhere. */
export function ConfirmDrawing() {
  return (
    <div className="wa-mac" data-dialog role="img" aria-label="Two buttons: the gray Bypass System Protections, which is the right one, and the blue Choose Folders">
      <span className="wa-mac-buttons">
        <span className="wa-mac-button" data-mark>Bypass System Protections</span>
        <span className="wa-mac-button" data-blue>Choose Folders</span>
      </span>
    </div>
  );
}

/** The question macOS 15 and 26 ask when Dusk opens WhatsApp's chats. */
export function QuestionDrawing({ program }: { program: Program }) {
  return (
    <div className="wa-mac" data-dialog role="img" aria-label={`The question: ${program.name} would like to access data from other apps. Its buttons are Don't Allow and Allow.`}>
      <ProgramIcon {...program} />
      <span className="wa-mac-text">“{program.name}” would like to access data from other apps.</span>
      <span className="wa-mac-buttons">
        <span className="wa-mac-button">Don't Allow</span>
        <span className="wa-mac-button" data-mark>Allow</span>
      </span>
    </div>
  );
}
