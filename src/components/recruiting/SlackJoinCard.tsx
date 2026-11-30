import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";

export const COMPANY_HUB = {
  name: "#general",
  url: "https://apex-financial-co.slack.com/archives/C0BSRRNVC2V",
} as const;

export function SlackCompanyHubLink() {
  return (
    <Button asChild size="sm" variant="outline" className="min-h-11">
      <a href={COMPANY_HUB.url} title={COMPANY_HUB.name} target="_blank" rel="noopener noreferrer">
        <MessageSquare className="mr-1.5 h-4 w-4" aria-hidden /> Open Slack
      </a>
    </Button>
  );
}
