/*
 * Added to T3 Code's interface. It is no part of T3 Code. `scripts/lib/inside-t3-pieces.mjs` fills in the words
 * between two @.
 */
import { type ComponentType, type ReactNode, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { isElectron } from "../env";
import {
  begin,
  BUILT_FOR,
  COMPANION,
  current,
  forgetAddress,
  goTo,
  holdWhile,
  isTyped,
  letGo,
  NOTICE_MS,
  openCompanion,
  type Place,
  press,
  showIn,
  showNoticesWith,
  subscribe,
  tryAddress,
  tryAgain,
} from "./companion-link";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { Input } from "./ui/input";
import { SidebarInset } from "./ui/sidebar";
import { toastManager } from "./ui/toast";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export { COMPANION, openCompanion };

const SOURCE = "@SOURCE@";
const T3_SOURCE = "https://github.com/pingdotgg/t3code/tree/@COMMIT@";

export function CompanionMark() {
  return <img alt="" className="size-4 shrink-0" src="/companion.svg" />;
}

const useNow = () => useSyncExternalStore(subscribe, current);

showNoticesWith((notice, open, gone) => {
  const toast = toastManager.add({
    type: "info",
    title: notice.title,
    description: notice.text,
    timeout: 0,
    onRemove: gone,
    data: { dismissAfterVisibleMs: NOTICE_MS, hideCopyButton: true, leadingIcon: <CompanionMark /> },
    actionProps: { children: "Open", onClick: open },
  });
  return () => toastManager.close(toast);
});

// After T3's own start: once its page is loaded and has nothing more to do.
const beginSoon = () => void window.requestIdleCallback(() => void begin(), { timeout: 5_000 });
if (document.readyState === "complete") beginSoon();
else window.addEventListener("load", beginSoon, { once: true });

/** The entry in the side bar. `item` is T3's own kind of entry there. */
export function CompanionEntry({
  item: Item,
  leave,
}: {
  readonly item: ComponentType<{ icon: ReactNode; label: string; onClick: () => void }>;
  readonly leave: () => void;
}) {
  const { count } = useNow();
  const waits = count === 1 ? "1 request waits" : `${count} requests wait`;
  return (
    <Item
      icon={
        <>
          <CompanionMark />
          {count > 0 ? (
            <span
              aria-hidden
              className="absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-3xs font-semibold text-primary-foreground tabular-nums ring-2 ring-sidebar"
              data-companion-count
            >
              {count > 99 ? "99+" : count}
            </span>
          ) : null}
        </>
      }
      label={count > 0 ? `${COMPANION}, ${waits}` : COMPANION}
      onClick={() => {
        leave();
        openCompanion();
      }}
    />
  );
}

function PlaceTab({ place }: { readonly place: Place }) {
  const tab = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (place.here) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [place.here]);
  return (
    <span className="shrink-0" ref={tab}>
      <Button
        aria-current={place.here ? "page" : undefined}
        className={place.here ? "bg-accent" : undefined}
        onClick={() => goTo(place.id)}
        size="sm"
        variant={place.here ? "ghost" : "ghost-muted"}
      >
        {place.name}
        {place.count > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums">{place.count > 99 ? "99+" : place.count}</span>
        ) : null}
      </Button>
    </span>
  );
}

function NoAnswer() {
  const { address, held, problem, trying } = useNow();
  const field = useRef<HTMLInputElement>(null);
  // What a person types here must not end up in the companion's page when that comes back.
  useLayoutEffect(
    () => holdWhile(() => field.current === document.activeElement || !!field.current?.value.trim()),
    [],
  );
  return (
    <Empty
      className="absolute inset-0 z-10 bg-background"
      data-companion-form
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) letGo();
      }}
    >
      <EmptyHeader aria-live="polite">
        <EmptyTitle>{held ? `${COMPANION} answers again` : `${COMPANION} does not answer`}</EmptyTitle>
        <EmptyDescription>
          {held
            ? `It is at ${address}. What you typed stays here until you open it.`
            : `Nothing came from ${address}. Start ${COMPANION} there or bring it up to date. This page opens by itself then.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button disabled={trying} onClick={held ? press : tryAgain}>
          {held ? `Open ${COMPANION}` : trying ? "Trying…" : "Try again"}
        </Button>
        <form
          className="flex w-full flex-col gap-2 text-left"
          onSubmit={(event) => {
            event.preventDefault();
            tryAddress(String(new FormData(event.currentTarget).get("address") ?? ""));
          }}
        >
          <label className="text-sm font-medium" htmlFor="companion-address">
            {COMPANION} at another address
          </label>
          <span className="flex gap-2">
            <Input
              autoComplete="off"
              className="flex-1"
              id="companion-address"
              name="address"
              placeholder="https://"
              ref={field}
              spellCheck={false}
            />
            <Button disabled={trying} type="submit" variant="outline">
              Use it
            </Button>
          </span>
          <span className="min-h-5 text-sm text-destructive-foreground" role="alert">
            {problem}
          </span>
        </form>
        <p className="text-sm text-muted-foreground">
          No {COMPANION} yet?{" "}
          <a className="underline underline-offset-2" href={SOURCE} rel="noreferrer noopener" target="_blank">
            Get it here
          </a>
          .
        </p>
      </EmptyContent>
    </Empty>
  );
}

export function CompanionPage() {
  const place = useRef<HTMLDivElement>(null);
  const { held, page, places } = useNow();
  useLayoutEffect(() => showIn(place.current!), []);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b text-sm font-medium">
        <h1 className={places.length > 0 ? "sr-only" : undefined}>{COMPANION}</h1>
        {places.length > 0 ? (
          <nav
            aria-label={COMPANION}
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none]"
          >
            {places.map((one) => (
              <PlaceTab key={one.id} place={one} />
            ))}
          </nav>
        ) : null}
      </WorkspacePageHeader>
      <div className="relative flex min-h-0 flex-1 flex-col" ref={place}>
        {page === "silent" || held ? <NoAnswer /> : null}
      </div>
    </SidebarInset>
  );
}

/** Below Settings > About: what this is, and what it is not. */
export function CompanionNote() {
  const { address } = useNow();
  const link = (href: string, words: string) => (
    <a className="underline underline-offset-2" href={href} rel="noreferrer noopener" target="_blank">
      {words}
    </a>
  );
  return (
    <p className="shrink-0 border-t px-6 py-3 text-center text-xs text-muted-foreground" data-companion-note>
      This interface is {COMPANION}. It is unofficial, and not affiliated with, endorsed by or maintained by T3 Tools, Inc.
      Built from {link(T3_SOURCE, `the source of T3 Code ${BUILT_FOR}`)}. {link(SOURCE, `Source of ${COMPANION}`)}.
      {isTyped() ? (
        <>
          {" "}
          It shows {COMPANION} at {address}, which was typed here.{" "}
          <button className="cursor-pointer underline underline-offset-2" onClick={forgetAddress} type="button">
            Leave this address
          </button>
          .
        </>
      ) : null}
    </p>
  );
}
