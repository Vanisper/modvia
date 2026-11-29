import { createValidationIssue } from "./collector.ts";
import type { ValidationIssue } from "./types.ts";

/** 公开的跨上下文识别协议：ValidationError.is 依赖全局注册符号并要求携带非空 issues 数组 */
const errorBrand = Symbol.for("modvia.ValidationError");
/** 内部授信快速通道标记：IssueCollector.frozenIssues() 产出的数组及元素均已深冻结，免除二次拷贝 */
const trustedFrozenIssues = Symbol("modvia.trustedFrozenIssues");

export class ValidationError extends Error {
  override readonly name = "ValidationError";
  readonly issues: readonly ValidationIssue[];

  /** 跨上下文判断目标值是否为合法的 Modvia 校验异常实例（必须含至少一条校验问题） */
  static is(this: void, value: unknown): value is ValidationError {
    if (typeof value !== "object" || value === null) return false;
    try {
      if (Reflect.get(value, errorBrand) !== true) return false;
      const issues: unknown = Reflect.get(value, "issues");
      return Array.isArray(issues) && issues.length > 0;
    } catch {
      return false;
    }
  }

  constructor(issues: readonly ValidationIssue[], trusted?: typeof trustedFrozenIssues) {
    if (!Array.isArray(issues)) {
      throw new TypeError("ValidationError requires an array of ValidationIssue objects");
    }
    if (issues.length === 0) {
      throw new RangeError("ValidationError requires at least one ValidationIssue");
    }
    super(issues.map(formatIssue).join("\n"));
    this.issues =
      trusted === trustedFrozenIssues
        ? issues
        : Object.freeze(
            issues.map((issue) =>
              createValidationIssue(
                Object.freeze([...issue.path]),
                issue.code,
                issue.message,
                issue.params,
              ),
            ),
          );
    Object.defineProperty(this, errorBrand, { value: true });
  }
}

/** 内部热路径出口：直接以收集器已冻结的问题数组构造 ValidationError */
export function createTrustedValidationError(
  frozenIssues: readonly ValidationIssue[],
): ValidationError {
  return new ValidationError(frozenIssues, trustedFrozenIssues);
}

function formatIssue(issue: ValidationIssue): string {
  const path = issue.path.reduce<string>(
    (text, segment) =>
      typeof segment === "number" ? `${text}[${segment}]` : text ? `${text}.${segment}` : segment,
    "",
  );
  return `${path || "input"}: ${issue.message}`;
}
