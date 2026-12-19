export const tasks: { id: string; prompt: string; expected: string }[] = [
  {
    id: "js-default-nullish",
    prompt: `Trace this JavaScript exactly:\n\nfunction f(x = 3) { return x ?? 4; }\nconst a = f();\nconst b = f(undefined);\nconst c = f(null);\nconsole.log(\`${"${a}${b}${c}"}\`);\n\nOutput the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation.`,
    expected: "334",
  },
  {
    id: "js-map-parseint",
    prompt: `Trace this JavaScript exactly:\n\nconsole.log(['10', '2', '1'].map(parseInt).join(','));\n\nOutput the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation.`,
    expected: "10,NaN,1",
  },
  {
    id: "js-sparse-map",
    prompt: `Trace this JavaScript exactly:\n\nconst a = [,,2];\nconst b = a.map((v, i) => i + v);\nconsole.log(\`${"${b.length}|${0 in b}|${b[2]}"}\`);\n\nOutput the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation.`,
    expected: "3|false|4",
  },
  {
    id: "js-short-circuit-increments",
    prompt: `Trace this JavaScript exactly:\n\nlet x = 0;\nconst a = x++ || ++x;\nconst b = x++ && ++x;\nconsole.log(\`${"${a}|${b}|${x}"}\`);\n\nOutput the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation.`,
    expected: "2|4|4",
  },
  {
    id: "js-microtask-order",
    prompt: `Assume standard JavaScript Promise and queueMicrotask semantics in Node.js. Trace this program:\n\nconst log = [];\nPromise.resolve().then(() => log.push('p'));\nqueueMicrotask(() => log.push('q'));\nlog.push('s');\nsetTimeout(() => console.log(log.join('')), 0);\n\nOutput the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation.`,
    expected: "spq",
  },
];

export function grade(id: string, answer: string): boolean {
  const task = tasks.find((candidate) => candidate.id === id);
  return task !== undefined && answer === task.expected;
}
