import { freezeIssueParams, INVALID, type Invalid, type IssueCollector } from "./collector.ts";
import { ValidationError } from "./errors.ts";
import { assertValueCodec } from "./guards.ts";
import { kernelOf, type Kernel, type Side, type Step } from "./internals.ts";
import type {
  CodecContext,
  CodecIssueInput,
  DecodeContext,
  EncodeContext,
  Failed,
  IssueCode,
  IssueParams,
  PathSegment,
  StandardCodec,
} from "./types.ts";

export type PathMapper = (path: readonly PathSegment[]) => readonly PathSegment[];

const abortBrand = Symbol("modvia.abort");
const issuedFailedMarkers = new WeakSet<object>();
const CLOSED_CONTEXT_MESSAGE = "Codec context cannot be used after its callback has returned";

interface AbortSignal {
  readonly [abortBrand]: true;
  readonly code: IssueCode;
  readonly message: string;
  readonly params?: IssueParams;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Partial<AbortSignal>)[abortBrand] === true
  );
}

function createFailedMarker(): Failed {
  const marker = Object.freeze({}) as Failed;
  issuedFailedMarkers.add(marker);
  return marker;
}

function isIssuedFailedMarker(value: unknown): boolean {
  return typeof value === "object" && value !== null && issuedFailedMarkers.has(value);
}

function assertValidPathSegments(path: unknown): asserts path is readonly PathSegment[] {
  if (!Array.isArray(path)) {
    throw new TypeError("context.issue path must be an array of string or integer segments");
  }
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    if (typeof seg !== "string" && !(typeof seg === "number" && Number.isSafeInteger(seg))) {
      throw new TypeError("context.issue path segments must be strings or safe integers");
    }
  }
}

let closeContext: (context: CheckContext) => void;
let assertContextOpen: (context: CheckContext) => void;
let collectorOf: (context: CheckContext) => IssueCollector;
let failedMarkerOf: (context: CheckContext) => Failed;

/**
 * 回调期轻量执行上下文基类：无构造期闭包捕获，原型上提供惰性绑定的 failed 访问器，保留 V8 标量替换优化
 */
class CheckContext implements CodecContext {
  #open = true;
  readonly #collector: IssueCollector;
  readonly #pathMapper: (() => PathMapper | undefined) | undefined;
  #mapperResolved = false;
  #mapper: PathMapper | undefined;
  #failedMarker: Failed | undefined;
  #boundFailed: ((this: void, value: unknown) => value is Failed) | undefined;

  static {
    closeContext = (context) => {
      context.#open = false;
    };
    assertContextOpen = (context) => {
      if (!context.#open) throw new Error(CLOSED_CONTEXT_MESSAGE);
    };
    collectorOf = (context) => context.#collector;
    failedMarkerOf = (context) => (context.#failedMarker ??= createFailedMarker());
  }

  constructor(collector: IssueCollector, pathMapper?: () => PathMapper | undefined) {
    this.#collector = collector;
    this.#pathMapper = pathMapper;
  }

  get failed(): (this: void, value: unknown) => value is Failed {
    return (this.#boundFailed ??= (value: unknown): value is Failed =>
      this.#failedMarker !== undefined && value === this.#failedMarker);
  }

  fail(code: IssueCode, message: string, params?: IssueParams): never {
    if (!this.#open) throw new Error(CLOSED_CONTEXT_MESSAGE);
    if (typeof code !== "string" || code.length === 0 || typeof message !== "string") {
      throw new TypeError("context.fail requires a non-empty code and a message string");
    }
    const frozenParams = freezeIssueParams(params);
    const signal: AbortSignal =
      frozenParams === undefined
        ? { [abortBrand]: true, code, message }
        : { [abortBrand]: true, code, message, params: frozenParams };
    // oxlint-disable-next-line no-throw-literal -- 内部零调用栈开销中断信号，由紧邻执行器捕获转为 Issue
    throw signal;
  }

  issue(detail: CodecIssueInput): Failed {
    if (!this.#open) throw new Error(CLOSED_CONTEXT_MESSAGE);
    if (
      typeof detail !== "object" ||
      detail === null ||
      typeof detail.code !== "string" ||
      detail.code.length === 0 ||
      typeof detail.message !== "string"
    ) {
      throw new TypeError("context.issue requires a non-empty code and a message string");
    }
    const rawPath = detail.path;
    if (rawPath === undefined) {
      this.#collector.add(detail.code, detail.message, detail.params);
      return failedMarkerOf(this);
    }
    assertValidPathSegments(rawPath);
    if (rawPath.length === 0) {
      this.#collector.add(detail.code, detail.message, detail.params);
      return failedMarkerOf(this);
    }
    const mapper = this.#resolveMapper();
    const path = mapper !== undefined ? mapper(rawPath) : rawPath;
    this.#collector.addAt(path, detail.code, detail.message, detail.params);
    return failedMarkerOf(this);
  }

  #resolveMapper(): PathMapper | undefined {
    if (!this.#mapperResolved) {
      this.#mapper = this.#pathMapper?.();
      this.#mapperResolved = true;
    }
    return this.#mapper;
  }
}

/** Codec.define handler 专用上下文：扩展只读冻结 state 与按方向运行子 Codec 的 run 方法 */
class HandlerContext<S extends object> extends CheckContext {
  readonly #side: Side;
  readonly #state: Readonly<S>;
  #lastChild: unknown;
  #lastStep: Step<unknown> | undefined;

  constructor(collector: IssueCollector, side: Side, state: Readonly<S>) {
    super(collector);
    this.#side = side;
    this.#state = state;
  }

  get state(): Readonly<S> {
    return this.#state;
  }

  run(child: StandardCodec<unknown, unknown>, input: unknown, at?: PathSegment): unknown {
    assertContextOpen(this);
    if (child !== this.#lastChild) {
      assertValueCodec(child, "context.run");
      this.#lastStep = kernelOf(child)[this.#side];
      this.#lastChild = child;
    }
    const collector = collectorOf(this);
    if (at === undefined) {
      const output = this.#lastStep!(input, collector);
      return output === INVALID ? failedMarkerOf(this) : output;
    }
    collector.pushSegment(at);
    try {
      const output = this.#lastStep!(input, collector);
      return output === INVALID ? failedMarkerOf(this) : output;
    } finally {
      collector.popSegment();
    }
  }
}

Object.freeze(CheckContext.prototype);
Object.freeze(HandlerContext.prototype);

/**
 * 在回调上下文内执行用户函数，统一收敛内核契约：
 * - 执行期间记录过任何问题时丢弃返回值并判为失败（多错收集天然成立）
 * - context.fail 的中断信号与嵌套 ValidationError 转为问题，其他异常原样传播
 * - 跨调用伪造返回历史 Failed 标记却未记录任何问题时抛 TypeError，守住「失败 ⇒ 至少一条问题」
 * - 回调结束后立即关闭 context 私有守卫
 */
function runWithContext<Input, Context extends CheckContext, Output>(
  context: Context,
  collector: IssueCollector,
  input: Input,
  invoke: (input: Input, context: Context) => Output,
): Output | Invalid {
  const mark = collector.mark();
  let output: Output;
  try {
    output = invoke(input, context);
  } catch (error) {
    if (isAbortSignal(error)) {
      return collector.add(error.code, error.message, error.params);
    }
    if (ValidationError.is(error)) {
      return collector.addRelativeIssues(error.issues);
    }
    throw error;
  } finally {
    closeContext(context);
  }
  if (collector.mark() > mark) return INVALID;
  if (!Object.is(output, input) && isIssuedFailedMarker(output)) {
    throw new TypeError("A codec handler returned a Failed marker without any recorded issue");
  }
  return output;
}

/** 在回调作用域内执行 .check 规则，返回是否记录了校验问题 */
export function runCheckRule<T>(
  collector: IssueCollector,
  value: T,
  rule: (value: T, context: CodecContext) => void,
  pathMapper?: () => PathMapper | undefined,
): boolean {
  return (
    runWithContext(new CheckContext(collector, pathMapper), collector, value, rule) === INVALID
  );
}

/** 由一对用户 handler 构造执行内核：每次调用创建独立 HandlerContext，方向即 handler 所在一侧 */
export function handlerKernel<T, Encoded, S extends object>(
  decodeFn: (input: unknown, context: DecodeContext<S>) => T | Failed,
  encodeFn: (input: unknown, context: EncodeContext<S>) => Encoded | Failed,
  state: Readonly<S>,
  sameType?: boolean,
): Kernel<T, Encoded> {
  return {
    sameType,
    decode: (input, collector) =>
      runWithContext(
        new HandlerContext(collector, "decode", state) as unknown as DecodeContext<S> &
          CheckContext,
        collector,
        input,
        decodeFn,
      ) as T | Invalid,
    encode: (input, collector) =>
      runWithContext(
        new HandlerContext(collector, "encode", state) as unknown as EncodeContext<S> &
          CheckContext,
        collector,
        input,
        encodeFn,
      ) as Encoded | Invalid,
  };
}
