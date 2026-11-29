import {
  matchesTokenRouteModelPattern,
  parseTokenRouteRegexPattern,
} from '../../../shared/tokenRoutePatterns.js';

export interface ModelRulePreviewIssue {
  rule: string;
  reason: string;
}

export interface ModelRulePreview {
  /** 规则实际能命中的模型（按传入顺序）。 */
  matched: string[];
  /** 写错或不受支持的规则，以及在真实路由里永远不会生效的原因。 */
  invalid: ModelRulePreviewIssue[];
}

const MAX_RULE_LENGTH = 256;

/** 一行一条规则；空行忽略，便于和保存逻辑保持一致。 */
export function splitModelRuleLines(text: string): string[] {
  return String(text || '')
    .split(/\r?\n/g)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * 把白名单规则套到已知模型列表上，供编辑器实时预览。
 *
 * 与运行时保持一致：只有 `re:` 开头才按正则解析（并受安全校验约束），
 * 其余按 `*` / `?` 通配匹配；因此像 `^deepseek-.*$` 这种漏写前缀的写法
 * 在这里同样命中 0 条，能当场暴露出来。
 */
export function previewModelRuleMatches(models: string[], rules: string[]): ModelRulePreview {
  const invalid: ModelRulePreviewIssue[] = [];
  const usable: string[] = [];

  for (const rule of rules) {
    const normalized = rule.trim();
    if (!normalized) continue;
    if (normalized.length > MAX_RULE_LENGTH) {
      invalid.push({ rule: normalized, reason: `规则超过 ${MAX_RULE_LENGTH} 个字符` });
      continue;
    }
    if (normalized.toLowerCase().startsWith('re:')) {
      const parsed = parseTokenRouteRegexPattern(normalized);
      if (parsed.error) {
        invalid.push({ rule: normalized, reason: parsed.error });
        continue;
      }
    }
    usable.push(normalized);
  }

  const matched = models.filter((model) => usable.some((rule) => (
    matchesTokenRouteModelPattern(model, rule)
  )));

  return { matched, invalid };
}
