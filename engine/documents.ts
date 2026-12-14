import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import mammoth from "mammoth";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { Agent, fetch } from "undici";

const MAX_CHARS = 150_000;
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

function cap(text: string): string {
  if (text.length <= MAX_CHARS) return text.trim();
  return text.slice(0, MAX_CHARS).trim() + "\n\n[...document truncated at 150,000 characters]";
}

export async function extractPdf(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer), isEvalSupported: false });
  try {
    return cap((await parser.getText()).text);
  } finally {
    await parser.destroy();
  }
}

export async function extractDocx(buffer: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer });
  return cap(result.value);
}

const skippedTags = new Set(["script", "style", "nav", "header", "footer", "aside", "iframe", "noscript"]);
type HtmlNode = DefaultTreeAdapterMap["node"];

function readHtml(html: string) {
  const content = { title: "", article: "", main: "", roleMain: "", body: "" };
  type Section = keyof typeof content;
  const stack: Array<{ node: HtmlNode; sections: Section[] }> = [{ node: parse(html), sections: [] }];
  while (stack.length) {
    const entry = stack.pop()!;
    const { node } = entry;
    let { sections } = entry;
    if ("value" in node) {
      for (const section of sections) content[section] += node.value;
    }
    if ("tagName" in node) {
      if (skippedTags.has(node.tagName) || node.attrs.some(
        ({ name, value }) => (name === "id" || name === "class") && value.includes("ad"),
      )) continue;
      if (node.tagName === "article" || node.tagName === "main" || node.tagName === "body" || node.tagName === "title") {
        sections = [...sections, node.tagName];
      }
      if (node.attrs.some(({ name, value }) => name === "role" && value === "main")) {
        sections = [...sections, "roleMain"];
      }
    }
    if ("childNodes" in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        stack.push({ node: node.childNodes[index]!, sections });
      }
    }
  }
  return {
    text: cap((content.article || content.main || content.roleMain || content.body).replace(/\s{3,}/g, "\n\n")),
    title: content.title.trim() || undefined,
  };
}

export function extractHtml(html: string): string {
  return readHtml(html).text;
}

function publicAddress(address: string): boolean {
  return ipaddr.process(address).range() === "unicast";
}

export async function fetchUrl(url: string): Promise<{ text: string; title: string | undefined; contentType: string }> {
  const dispatcher = new Agent({
    connect: {
      lookup: (hostname, options, callback) => {
        // Validate the exact addresses handed to the socket to avoid a second DNS lookup.
        lookup(hostname, { ...options, all: true }, (error, addresses) => {
          if (error || addresses.length === 0 || addresses.some(({ address }) => !publicAddress(address))) {
            callback(error ?? new Error("Document URL must resolve to public addresses"), "", 0);
            return;
          }
          const first = addresses[0]!;
          if (options.all) callback(null, addresses);
          else callback(null, first.address, first.family);
        });
      },
    },
  });
  const signal = AbortSignal.timeout(15_000);

  try {
    let target = new URL(url);
    let response: Awaited<ReturnType<typeof fetch>>;
    for (let redirects = 0; ; redirects++) {
      const literal = target.hostname.replace(/^\[|\]$/g, "");
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password ||
          target.port || (isIP(literal) && !publicAddress(literal))) {
        throw new Error("Document URL must be a public HTTP or HTTPS address");
      }

      response = await fetch(target, { dispatcher, signal, redirect: "manual", headers: { "User-Agent": "ThinkTank/1.0" } });
      const location = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
      await response.body?.cancel();
      if (redirects >= 4) throw new Error("Too many document redirects");
      target = new URL(location, target);
    }
    if (!response.ok) throw new Error(`Document server returned HTTP ${response.status}`);
    if (Number(response.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) {
      throw new Error("Document exceeds the 10 MB download limit");
    }

    const chunks: Uint8Array[] = [];
    const reader = response.body?.getReader();
    let length = 0;
    if (reader) {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.length;
        if (length > MAX_DOWNLOAD_BYTES) throw new Error("Document exceeds the 10 MB download limit");
        chunks.push(chunk.value);
      }
    }
    const buffer = Buffer.concat(chunks, length);
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("application/pdf")) return { text: await extractPdf(buffer), title: undefined, contentType: "pdf" };
    const raw = buffer.toString("utf8");
    if (type.includes("text/html") || raw.trimStart().startsWith("<")) {
      return { ...readHtml(raw), contentType: "html" };
    }
    return { text: cap(raw), title: undefined, contentType: "text" };
  } finally {
    await dispatcher.destroy();
  }
}
