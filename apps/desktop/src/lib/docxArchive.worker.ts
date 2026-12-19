import { DocxError, unpackDocx } from './docxArchive'

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    self.postMessage({ parts: unpackDocx(event.data) })
  } catch (error) {
    self.postMessage({
      errorCode: error instanceof DocxError ? error.code : 'invalid',
    })
  }
}
