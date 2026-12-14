import { AGENT_META } from "./agents.js";
import { FREE_COUNCIL_MODELS, isFreeOnly } from "./modelPolicy.js";
import type { AgentRole, CouncilMember, Mode, RouterOutput, ThinkTankConfig } from "./types.js";

const SPECIALTIES = {
  architecture: ["Systems Architect", "◈", "Compare design boundaries, alternatives, and maintenance costs.", /architect|system design|microservices|scalab|backend|platform|software/i],
  reliability: ["Reliability Engineer", "⚙", "Trace realistic failure modes and propose tests, monitoring, and recovery criteria.", /reliab|failure|test|uptime|deploy|recovery|latency/i],
  privacy: ["Privacy and Security Reviewer", "🔒", "Review data exposure, trust boundaries, and defensive safeguards. Focus on remediation and safe verification.", /privacy|personal data|authenticat|security|permission|encrypt/i],
  statistics: ["Statistician", "📊", "Challenge uncertainty, sampling, confounding, and whether the evidence supports the conclusion.", /statistic|dataset|benchmark|quantitative|hypothes|correlat|survey|metrics|data analysis/i],
  economics: ["Economist", "📈", "Compare opportunity costs, incentives, financial tradeoffs, and plausible alternatives.", /econom|budget|cost|pric|financial|market|invest|roi/i],
  evidence: ["Evidence Reviewer", "📚", "Separate reliable observations from inference. Identify the evidence that could change the conclusion.", /evidence|research|literature|source|peer.review|study/i],
  policy: ["Policy Analyst", "🏛", "Compare policy options, affected groups, implementation constraints, and likely consequences.", /polic|regulat|government|council|legislat|legal|law\b/i],
  experience: ["User Advocate", "👥", "Evaluate accessibility, adoption, unintended burdens, and whose needs are missing.", /user|accessib|usability|customer|design|stakeholder|community/i],
  operations: ["Operations Planner", "🗓", "Test feasibility, dependencies, sequencing, staffing, and measurable acceptance criteria.", /operat|roadmap|implement|logistic|rollout|staff|workflow/i],
  ethics: ["Ethics Reviewer", "⚖", "Surface competing values, consent, distribution of risks, and the strongest principled objection.", /ethic|fairness|consent|bias|equity|justice/i],
  environment: ["Environmental Analyst", "🌿", "Evaluate ecological impact, resource costs, time horizons, and credible measurement.", /energy|climate|environment|ecosystem|emission|pollinat|urban heat|sustainab/i],
  communication: ["Communication Strategist", "✍", "Examine audience, framing, clarity, and how the recommendation could be misunderstood.", /messag|communicat|market|audience|article|draft|write|editor|strategy/i],
} as const;

type Specialty = keyof typeof SPECIALTIES;
const fallbackSpecialties: Record<Mode, readonly Specialty[]> = {
  CODE_MODE: ["architecture", "reliability", "privacy"],
  DATA_MODE: ["statistics", "evidence", "operations"],
  RESEARCH_MODE: ["evidence", "operations", "ethics"],
};

export const specialtyMenu = Object.entries(SPECIALTIES)
  .map(([id, [, , focus]]) => `${id}: ${focus}`).join("\n");

export function validSpecialties(value: unknown): Specialty[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is Specialty =>
    typeof id === "string" && Object.hasOwn(SPECIALTIES, id),
  ))].slice(0, 3);
}

function coreMember(role: AgentRole): CouncilMember {
  const { name, emoji, description } = AGENT_META[role];
  return { id: role, role, name, emoji, focus: description };
}

export function buildCouncil(config: ThinkTankConfig, routing: RouterOutput): CouncilMember[] {
  const opening = [coreMember("researcher")];
  if (config.enableSteelman !== false) opening.push(coreMember("steelman"));
  const closing = [coreMember("synthesizer"), coreMember("judge")];
  if (config.council !== "adaptive") return [...opening, coreMember("adversary"), coreMember("expert"), ...closing];

  const topic = `${config.expertDomain ?? ""}\n${routing.suggested_domain}\n${config.input}`;
  const matches = (Object.keys(SPECIALTIES) as Specialty[]).filter(id => SPECIALTIES[id][3].test(topic));
  const selected = [...new Set([
    ...validSpecialties(routing.specialties),
    ...matches,
    ...(fallbackSpecialties[routing.mode] ?? fallbackSpecialties.RESEARCH_MODE),
  ])].slice(0, 3);
  const specialists = selected.map((id): CouncilMember => {
    const [name, emoji, focus] = SPECIALTIES[id];
    return { id, role: "expert", name, emoji, focus };
  });
  const challenger = {
    ...coreMember("adversary"),
    name: "The Challenger",
    focus: "Tests the strongest claims and presents a credible countercase.",
  };
  return [...opening, ...specialists, challenger, ...closing];
}

export function freeCouncilModel(position: number) {
  return isFreeOnly()
    ? FREE_COUNCIL_MODELS[position % FREE_COUNCIL_MODELS.length]
    : undefined;
}
