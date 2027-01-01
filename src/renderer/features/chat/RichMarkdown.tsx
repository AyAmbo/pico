import ReactMarkdown, { type Options } from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import "katex/dist/katex.min.css";

export default function RichMarkdown({ math, remarkPlugins = [], ...props }: Options & { math: boolean }) {
  return (
    <ReactMarkdown
      {...props}
      remarkPlugins={math ? [...(remarkPlugins ?? []), remarkMath] : remarkPlugins}
      rehypePlugins={[...(math ? [rehypeKatex] : []), [rehypeHighlight, { detect: false, ignoreMissing: true }]]}
    />
  );
}
