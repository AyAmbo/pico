import { FileLink } from "../files/Review";
import { fileReference } from "@shared/review";
import { ChatImage } from "./ChatImage";
import { memo, useState, type ReactNode } from "react";
import { useUi } from "../../stores/ui";
import { useApp } from "../../stores/app";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "lucide-react";
import { invoke } from "../../lib/api";

function textOfNode(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOfNode).join("");
  if (typeof node === "object" && "props" in node) return textOfNode((node as { props: { children?: ReactNode } }).props.children);
  return "";
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="icon-btn sm"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

const pageLink = /^pico:\/\/open\/(container|permissions|access|files|templates)$/;
const sessionLink = /^pico:\/\/session\/([\w-]+)$/;
function urlTransform(url: string) {
  return fileReference(url) || pageLink.test(url) || sessionLink.test(url) ? url : defaultUrlTransform(url);
}
// Link bare file locations in prose only. Leave commands, URLs and fenced code untouched.
function locations(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(locations);
  if (typeof node !== "string" || (!node.includes("/") && !node.includes(":"))) return node;
  const pattern =
    /(?:^|(?<=\s|\())(?:(?:\/workspace\/|\/grants\/|\.\/|[\w.-]+\/)[\w./-]*[\w-](?::\d+(?::\d+)?|#L\d+)?|[\w.-]+\.[\w-]+(?::\d+(?::\d+)?|#L\d+))(?=$|[\s,.)\]])/g;
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of node.matchAll(pattern)) {
    const path = match[0];
    if (!fileReference(path) || (!path.includes(".") && !path.startsWith("/") && !path.includes(":"))) continue;
    out.push(node.slice(last, match.index), <FileLink key={match.index} path={path} />);
    last = match.index + path.length;
  }
  return last ? [...out, node.slice(last)] : node;
}
const components: Components = {
  p: ({ children }) => <p>{locations(children)}</p>,
  li: ({ children, ...props }) => <li className={props.className}>{locations(children)}</li>,
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children;
    const className = (child as { props?: { className?: string } } | undefined)?.props?.className ?? "";
    const lang = /language-([\w+-]+)/.exec(className)?.[1] ?? "";
    const text = textOfNode(children).replace(/\n$/, "");
    return (
      <div className="code-block">
        <div className="code-head">
          <span className="code-lang">{lang || "text"}</span>
          <CopyButton text={text} label="Copy code" />
        </div>
        <pre>{children}</pre>
      </div>
    );
  },
  code({ children, className }) {
    const value = typeof children === "string" ? children : "";
    if (!className && value && !/\s/.test(value) && /(?:\/|\.\w{1,12}(?::\d+|#L\d+)?$)/.test(value) && fileReference(value))
      return (
        <code>
          <FileLink path={value} />
        </code>
      );
    return <code className={className}>{children}</code>;
  },
  a({ href, children }) {
    if (href && !href.startsWith("#") && fileReference(href)) return <FileLink path={href}>{textOfNode(children) || href}</FileLink>;
    const target = pageLink.exec(href ?? "")?.[1],
      sessionId = sessionLink.exec(href ?? "")?.[1];
    if (target || sessionId)
      return (
        <button
          className="session-reference"
          title={href}
          onClick={() => {
            const ui = useUi.getState();
            if (sessionId && useApp.getState().sessions.some((s) => s.id === sessionId)) ui.navigate({ kind: "session", id: sessionId });
            else if (target === "templates") ui.navigate({ kind: "page", page: "settings", section: "templates" });
            else if (ui.route.kind === "session" && (target === "permissions" || target === "container" || target === "files" || target === "access"))
              ui.setSessionTab(ui.route.id, target);
          }}
        >
          {children}
        </button>
      );
    return (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault();
          if (href && /^https?:\/\//.test(href)) void invoke("app:openExternal", { url: href });
        }}
        title={href}
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="md-table">
        <table>{children}</table>
      </div>
    );
  },
  img({ src, alt }) {
    // Remote images are blocked by CSP; show the alt text with the link instead.
    if (typeof src === "string" && /^(data:|blob:)/.test(src)) return <ChatImage src={src} alt={alt || "Image"} />;
    return <span className="md-img-alt">[image: {alt || src}]</span>;
  },
};

const remark = [remarkGfm, remarkMath];
const rehype = [rehypeKatex, [rehypeHighlight, { detect: false, ignoreMissing: true }]] as never;

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const math = useApp((s) => s.state?.settings.appearance.math !== false);
  return (
    <div className="md">
      <ReactMarkdown
        urlTransform={urlTransform}
        remarkPlugins={math ? remark : [remarkGfm]}
        rehypePlugins={math ? rehype : ([[rehypeHighlight, { detect: false, ignoreMissing: true }]] as never)}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
