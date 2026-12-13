import { APICallError, InvalidToolInputError, NoSuchToolError } from 'ai'
import { describe, expect, it } from 'vitest'
import { toStreamErrorText } from '../provider-error'

describe('toStreamErrorText', () => {
  it('names a malformed tool call instead of blaming the provider', () => {
    const error = new InvalidToolInputError({
      toolName: 'preview_record_payment',
      toolInput: '{"amount":100}',
      cause: new Error('Pass familyId, familyName or studentId'),
    })

    expect(toStreamErrorText(error)).toBe('invalidToolInput')
  })

  it('names a call to a tool that is not loaded', () => {
    const error = new NoSuchToolError({ toolName: 'unknown', availableTools: [] })

    expect(toStreamErrorText(error)).toBe('unknownTool')
  })

  it('keeps provider codes for provider failures', () => {
    const error = new APICallError({
      message: 'rate limited',
      url: 'https://provider.test',
      requestBodyValues: {},
      statusCode: 429,
      isRetryable: true,
    })

    expect(toStreamErrorText(error)).toBe('providerRateLimited')
    expect(toStreamErrorText(new Error('boom'))).toBe('providerError')
  })
})
