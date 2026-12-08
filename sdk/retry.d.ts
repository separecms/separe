// SPDX-License-Identifier: MIT
type FetchLike = (input: string, init?: any) => Promise<Response>
export declare const DEFAULT_MAX_RETRIES: number
export declare const defaultRetryDelay: (attempt: number) => number
export declare function withRetries<F extends FetchLike>(fetchImpl: F, options?: { maxRetries?: number; retryDelay?: (attempt: number) => number }): F
