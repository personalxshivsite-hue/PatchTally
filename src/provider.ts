export interface Invocation {
  command: string;
  args: string[];
  stdin?: string;
}
export interface Provider {
  build(prompt: string, model?: string): Invocation;
  parse(stdout: string): { answer: string; tokens: number | null };
}
