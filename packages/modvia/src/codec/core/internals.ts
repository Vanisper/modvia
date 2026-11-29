import { INVALID, type Invalid, type IssueCollector } from "./collector.ts";
import type { CodecDescriptor, StandardCodec } from "./types.ts";

/** 单向执行步骤：成功返回转换结果，失败返回私有 INVALID 并已在收集器中记录问题 */
export type Step<Out> = (input: unknown, collector: IssueCollector) => Out | Invalid;

/** 成对的双向执行内核：解码与编码各自独立成函数，可选携带单步领域规范化与同构快径标记 */
export interface Kernel<T = unknown, Encoded = unknown> {
  readonly decode: Step<T>;
  readonly encode: Step<Encoded>;
  /** 当 T 与 Encoded 同构且 encode 已直接返回规范态领域值时为 true（免除精化链与默认值二次解码） */
  readonly sameType?: boolean | undefined;
  /** 将候选领域值校验并规范化为规范态 T（供默认值守卫与跨层精化链复用） */
  readonly canonicalize?: Step<T> | undefined;
}

export type Side = "decode" | "encode";

const kernels = new WeakMap<object, Kernel>();
const descriptors = new WeakMap<object, CodecDescriptor>();

/** 登记标准 Codec 实例的私有内核与只读结构描述符（仅由 CodecImpl 构造期调用） */
export function registerCodec(codec: object, kernel: Kernel, descriptor: CodecDescriptor): void {
  kernels.set(codec, kernel);
  descriptors.set(codec, descriptor);
}

/** 判断目标值是否为本副本构造的标准 Codec 实例 */
export function isRegisteredCodec(value: unknown): value is StandardCodec {
  return typeof value === "object" && value !== null && kernels.has(value);
}

/** 读取标准 Codec 实例的执行内核 */
export function kernelOf<T, Encoded>(codec: StandardCodec<T, Encoded>): Kernel<T, Encoded> {
  const own = kernels.get(codec);
  if (own === undefined) {
    throw new TypeError("Expected a standard Modvia Codec instance");
  }
  return own as Kernel<T, Encoded>;
}

/** 读取标准 Codec 实例的只读结构描述符 */
export function descriptorOf(codec: object): CodecDescriptor {
  const own = descriptors.get(codec);
  if (own === undefined) {
    throw new TypeError("Expected a standard Modvia Codec instance");
  }
  return own;
}

/** 对候选领域值执行规范化与精化守卫校验（供字段 .default() 与精化链共用） */
export function validateDomainValue<T, Encoded>(
  kernel: Kernel<T, Encoded>,
  value: unknown,
  collector: IssueCollector,
): T | Invalid {
  if (kernel.canonicalize !== undefined) {
    return kernel.canonicalize(value, collector);
  }
  const encoded = kernel.encode(value, collector);
  if (encoded === INVALID) return INVALID;
  return kernel.sameType ? (encoded as unknown as T) : kernel.decode(encoded, collector);
}
