/** The inline Visualize and Team Board documents only need to run scripts. */
export const SCRIPT_ONLY_FRAME_SANDBOX = 'allow-scripts'

// WebRTC does not use the document's connect-src policy.
export const PRIVATE_FRAME_NETWORK_BOOTSTRAP =
  "['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'].forEach(function(k){try{delete window[k];window[k]=undefined}catch(e){}});"
