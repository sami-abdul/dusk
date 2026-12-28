/*
 * Added to T3 Code's interface by the command `inside-t3.sh`. It is no part of T3 Code. That command fills in
 * the words between two @.
 */
import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { isElectron } from "../env";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export const COMPANION = "@NAME@";
const ADDRESS = "@ADDRESS@";
const MARK = "@MARK@";

export function CompanionMark() {
  return <img alt="" className="size-4" src={MARK} />;
}

/** Whether it said that it is there. A frame that shows the browser's own error looks loaded from here. */
let state: "opening" | "here" | "silent" = "opening";
const readers = new Set<() => void>();
const become = (next: typeof state) => {
  state = next;
  for (const reader of readers) reader();
};
const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

/**
 * One frame for as long as this window lives. It waits out of sight while T3 shows another page, so what a
 * person typed, opened or scrolled to is there when they come back.
 */
let frame: HTMLIFrameElement | undefined;
let outOfSight: HTMLElement;
let openThread: (environmentId: string, threadId: string) => void = () => {};
let patience: number | undefined;
/** Whether the page that was loaded last said that it is there. Another one opens no threads. */
let answered = false;

function waitForIt(ms: number) {
  window.clearTimeout(patience);
  patience = window.setTimeout(() => become("silent"), ms);
}

/** Asks what the frame holds now. The browser's own error page says nothing. */
function ask() {
  answered = false;
  waitForIt(3_000);
  frame!.contentWindow?.postMessage({ type: "command-inbox:there" }, ADDRESS);
}

function load() {
  answered = false;
  become("opening");
  waitForIt(15_000);
  frame!.src = ADDRESS;
}

function hear({ data, origin, source }: MessageEvent) {
  if (source !== frame?.contentWindow || origin !== ADDRESS) return;
  if (data?.type === "command-inbox:here") {
    window.clearTimeout(patience);
    answered = true;
    become("here");
  } else if (answered && data?.type === "command-inbox:thread") {
    const { machine, thread } = data;
    if (typeof machine === "string" && typeof thread === "string") openThread(machine, thread);
  }
}

function theFrame() {
  if (frame) return frame;
  outOfSight = document.body.appendChild(document.createElement("div"));
  outOfSight.hidden = true;
  frame = document.createElement("iframe");
  frame.title = COMPANION;
  frame.allow = "microphone; clipboard-write; fullscreen";
  frame.className = "min-h-0 w-full flex-1 border-0";
  window.addEventListener("message", hear);
  outOfSight.append(frame);
  frame.addEventListener("load", ask);
  load();
  return frame;
}

/** Moves the frame without loading it again. */
function moveInto(place: HTMLElement) {
  if (theFrame().parentNode !== place) place.moveBefore(theFrame(), null);
}

export function CompanionPage() {
  const place = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const now = useSyncExternalStore(subscribe, () => state);

  useLayoutEffect(() => {
    openThread = (environmentId, threadId) =>
      void navigate({ to: "/threads/$environmentId/$threadId", params: { environmentId, threadId } });
  }, [navigate]);
  useLayoutEffect(() => {
    moveInto(place.current!);
    return () => moveInto(outOfSight);
  }, []);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b text-sm font-medium">
        <h1>{COMPANION}</h1>
      </WorkspacePageHeader>
      <div className="relative flex min-h-0 flex-1 flex-col" ref={place}>
        {now === "silent" ? (
          <Empty className="absolute inset-0 z-10 bg-background">
            <EmptyHeader>
              <EmptyTitle>{COMPANION} does not answer</EmptyTitle>
              <EmptyDescription>
                Nothing came from {ADDRESS}. Start {COMPANION} or bring it up to date, then try again.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={load}>Try again</Button>
            </EmptyContent>
          </Empty>
        ) : null}
      </div>
    </SidebarInset>
  );
}
