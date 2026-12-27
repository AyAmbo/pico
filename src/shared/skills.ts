export interface SkillPreview {
  name: string;
  description: string;
  text: string;
  files: string[];
}

export interface SkillReview {
  token: string;
  skills: SkillPreview[];
}

export type SkillAction =
  | { kind: "import"; token: string; names: string[]; group: string; enable: boolean }
  | { kind: "set"; names: string[]; enable: boolean | null }
  | { kind: "edit"; name: string; original: string; text: string; group: string }
  | { kind: "remove"; name: string; original: string };
