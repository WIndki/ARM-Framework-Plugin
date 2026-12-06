import matter from "gray-matter";
import { asRecord } from "@/types/domain";

const YAML_DELIMITER = "___ARM_YAML___";

function rejectExecutableFrontmatter(): never {
  throw new Error("Executable frontmatter is forbidden. Expected YAML");
}

// 显式传入选项，防止长时间运行的进程缓存每份文档的完整内容。
const yamlOptions = {
  language: "yaml",
  engines: {
    js: rejectExecutableFrontmatter,
    javascript: rejectExecutableFrontmatter,
    coffee: rejectExecutableFrontmatter,
  },
};

export function parseFrontmatter(content: string) {
  const parsed = matter(content, yamlOptions);
  const language = parsed.language?.toLowerCase();
  if (
    language &&
    /^(?:js|javascript|coffee|coffeescript|cson)$/u.test(language)
  )
    rejectExecutableFrontmatter();
  if (language && language !== "yaml" && language !== "yml")
    throw new Error("Expected YAML frontmatter");
  return parsed;
}

export function stringifyFrontmatter(
  content: string,
  data: Record<string, unknown>,
): string {
  return matter.stringify({ content }, data, yamlOptions);
}

/**
 * 解析无 frontmatter 分隔符的纯 YAML 映射文档。
 */
export function parseYamlRecord(raw: string): Record<string, unknown> {
  const normalized = raw.replaceAll("\r\n", "\n").trim();
  if (normalized.length === 0) return {};
  if (normalized.includes(YAML_DELIMITER)) {
    throw new Error(
      `YAML content contains reserved delimiter ${YAML_DELIMITER}`,
    );
  }
  const wrapped = `${YAML_DELIMITER}\n${normalized}\n${YAML_DELIMITER}\n`;
  const parsed = matter(wrapped, {
    ...yamlOptions,
    delimiters: [YAML_DELIMITER, YAML_DELIMITER],
  });
  const record = asRecord(parsed.data);
  if (!record) {
    throw new Error("Expected YAML document root to be a mapping object");
  }
  return record;
}

/**
 * 将对象序列化为纯 YAML 映射文本，保持空对象输出为空字符串。
 */
export function stringifyYamlRecord(record: Record<string, unknown>): string {
  if (Object.keys(record).length === 0) return "";
  const serialized = matter.stringify("", record, {
    ...yamlOptions,
    delimiters: [YAML_DELIMITER, YAML_DELIMITER],
  });
  const prefix = `${YAML_DELIMITER}\n`;
  if (!serialized.startsWith(prefix)) return "";
  const closingIndex = serialized.lastIndexOf(`\n${YAML_DELIMITER}`);
  if (closingIndex < prefix.length) {
    throw new Error("Failed to strip temporary YAML frontmatter delimiters");
  }
  const yamlBody = serialized.slice(prefix.length, closingIndex).trimEnd();
  return yamlBody.length > 0 ? `${yamlBody}\n` : "";
}
