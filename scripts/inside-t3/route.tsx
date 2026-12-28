import { createFileRoute } from "@tanstack/react-router";

import { CompanionPage } from "../components/companion";

export const Route = createFileRoute("/_chat/companion")({
  component: CompanionPage,
});
