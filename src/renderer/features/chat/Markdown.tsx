import { FileLink } from "../files/FileLink";
import { markdownGlobs } from "./markdown-globs";
import type { PluggableList } from "unified";
import { ChatImage } from "./ChatImage";
import { lazy, Suspense, memo, useState, type ReactNode } from "react";
import { useUi } from "../../stores/ui";
import { useApp } from "../../stores/app";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { clickWebLink } from "../../lib/web-links";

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
function localLink(url: string) {
  return !url.startsWith("#") && !url.startsWith("//") && /^[^:]+(?::\d+(?::\d+|-\d+)?)?$/.test(url);
}
function urlTransform(url: string) {
  return localLink(url) || pageLink.test(url) || sessionLink.test(url) ? url : defaultUrlTransform(url);
}
function looksLikePath(value: string) {
  return value.length <= 4000 && !value.includes("\n") && /\/|\.[\w-]+(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)?$/.test(value) && !/[*?]/.test(value);
}
// Link bare file locations in prose only. Leave commands, URLs and fenced code untouched.
function locations(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(locations);
  if (typeof node !== "string" || (!node.includes("/") && !node.includes("."))) return node;
  // Match a whole token before stripping sentence punctuation. A glob or
  // expression must never turn a valid-looking substring into a link.
  const pattern = /\S+/g;
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of node.matchAll(pattern)) {
    if (match[0].length > 4000) continue;
    let path = match[0].replace(/[,.!;:\]]+$/, "");
    let start = match.index;
    if (path.startsWith("(") && path.endsWith(")")) {
      path = path.slice(1, -1);
      start++;
    }
    if (path.split("(").length !== path.split(")").length) continue;
    if (!looksLikePath(path)) continue;
    out.push(node.slice(last, start), <FileLink key={match.index} path={path} />);
    last = start + path.length;
  }
  return last ? [...out, node.slice(last)] : node;
}
const components: Components = {
  p: ({ children }) => <p>{locations(children)}</p>,
  td: ({ children, style }) => <td style={style}>{locations(children)}</td>,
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
    if (!className && value && looksLikePath(value))
      return (
        <code>
          <FileLink path={value} />
        </code>
      );
    return <code className={className}>{children}</code>;
  },
  a({ href, children }) {
    if (href && localLink(href))
      return (
        <FileLink path={href} kind="url">
          {textOfNode(children) || href}
        </FileLink>
      );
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
    if (!href || !/^https?:\/\//i.test(href)) return <>{textOfNode(children)}</>;
    return (
      <a href={href} onClick={clickWebLink} title={href}>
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
    if (typeof src === "string" && localLink(src))
      return (
        <FileLink path={src} kind="url">
          {alt || src}
        </FileLink>
      );
    return <span className="md-img-alt">[image: {alt || src}]</span>;
  },
};

const RichMarkdown = lazy(() => import("./RichMarkdown"));

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const math = useApp((s) => s.state?.settings.appearance.math !== false);
  const remark: PluggableList = [remarkGfm, [markdownGlobs, text]];
  const base = (
    <ReactMarkdown urlTransform={urlTransform} remarkPlugins={remark} components={components}>
      {text}
    </ReactMarkdown>
  );
  // Only fenced code has a language for highlighting. Ordinary prose and
  // inline code can render immediately without loading the math engine.
  const rich = (math && text.includes("$")) || text.includes("```") || text.includes("~~~");
  return (
    <div className="md">
      {rich ? (
        <Suspense fallback={base}>
          <RichMarkdown math={math} urlTransform={urlTransform} remarkPlugins={remark} components={components}>
            {text}
          </RichMarkdown>
        </Suspense>
      ) : (
        base
      )}
    </div>
  );
});
