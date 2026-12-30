import type {} from "remark-parse";
import type { Plugin } from "unified";

/** Let micromark consume file wildcards as ordinary text before it pairs
 * stars as emphasis. This runs only in Markdown text, never in code blocks. */
export const markdownGlobs: Plugin<[string]> = function (source) {
  if (!source.includes("*")) return;
  const stars = new Set<number>();
  for (const match of source.matchAll(/[^\s\x60<>()\[\]"']+/g)) {
    // Keep matching emphasis around a path, including */dir/*.ts*.
    // A recursive glob such as **/dir/** ends in a slash before the stars.
    const wrapped = /^(\*{1,3})([^*].*?[^/*])\1[.,!;:]*$/.exec(match[0]);
    const token = wrapped?.[2] ?? match[0];
    if (!token.includes("*") || (!token.includes("/") && !/\*[^*]*\.[\w-]/.test(token))) continue;
    // Leave inline arithmetic and ordinary emphasis alone.
    if (/^\*+[^*./]/.test(token)) continue;
    const start = match.index + (wrapped?.[1]?.length ?? 0);
    const slash = token.includes("/");
    const dot = token.lastIndexOf(".");
    for (const run of token.matchAll(/\*+/g)) {
      if (slash || run.index < dot) {
        for (let i = 0; i < run[0].length; i++) stars.add(start + run.index + i);
      }
    }
  }
  if (!stars.size) return;
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    text: {
      42: {
        tokenize(effects, ok, no) {
          return (code) => {
            if (code !== 42 || !stars.has(this.now().offset)) return no(code);
            effects.enter("data");
            effects.consume(code);
            effects.exit("data");
            return ok;
          };
        },
      },
    },
  });
};
