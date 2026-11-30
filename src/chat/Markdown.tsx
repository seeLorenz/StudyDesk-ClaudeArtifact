import { useEffect, useMemo, useState } from "react";
import { normalizeMath, renderMarkdown } from "../lib/markdown";
import { fixMath } from "../lib/mathFix";

/** Rendered Markdown. Broken formulas get repaired once the text stops changing (so never mid-stream). */
export function useMarkdown(text: string): string {
  const [fixed, setFixed] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => void fixMath(normalizeMath(text)).then((ok) => ok && setFixed((n) => n + 1)), 1500);
    return () => clearTimeout(t);
  }, [text]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => renderMarkdown(text), [text, fixed]);
}

export function Markdown({ text }: { text: string }) {
  return <div className="md" dangerouslySetInnerHTML={{ __html: useMarkdown(text) }} />;
}
