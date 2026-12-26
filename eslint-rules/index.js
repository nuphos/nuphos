import noDuplicateComment from './no-duplicate-comment.js'
import noHistoryReferenceComment from './no-history-reference-comment.js'
import noLargeCommentBlock from './no-large-comment-block.js'
import noOrphanedDocComment from './no-orphaned-doc-comment.js'
import noRawRouteRegistration from './no-raw-route-registration.js'
import noUnawaitedAsyncAssertion from './no-unawaited-async-assertion.js'
import noUnscopedDataAccess from './no-unscoped-data-access.js'

export default {
  meta: { name: 'nuphos', version: '1.0.0' },
  rules: {
    'no-large-comment-block': noLargeCommentBlock,
    'no-duplicate-comment': noDuplicateComment,
    'no-history-reference-comment': noHistoryReferenceComment,
    'no-orphaned-doc-comment': noOrphanedDocComment,
    'no-unawaited-async-assertion': noUnawaitedAsyncAssertion,
    'no-raw-route-registration': noRawRouteRegistration,
    'no-unscoped-data-access': noUnscopedDataAccess,
  },
}
