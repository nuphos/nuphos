#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <Security/Security.h>
#include <node_api.h>

// Runs one WebAuthn request at a time through ASAuthorization. The main process has already
// checked the origin and relying party. Everything here runs on the app's main thread.

static napi_threadsafe_function reply;

static NSData* Decode(NSString* text) {
  NSString* base64 = [[text stringByReplacingOccurrencesOfString:@"-" withString:@"+"]
      stringByReplacingOccurrencesOfString:@"_" withString:@"/"];
  while (base64.length % 4) base64 = [base64 stringByAppendingString:@"="];
  return [[NSData alloc] initWithBase64EncodedString:base64 options:0];
}

static NSString* Encode(NSData* data) {
  NSString* base64 = [data base64EncodedStringWithOptions:0];
  base64 = [[base64 stringByReplacingOccurrencesOfString:@"+" withString:@"-"]
      stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
  return [base64 stringByReplacingOccurrencesOfString:@"=" withString:@""];
}

// Sends the one answer of the current request; later calls find no listener.
static void Finish(NSDictionary* body) {
  if (!reply) return;
  NSData* json = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
  char* text = strndup(static_cast<const char*>(json.bytes), json.length);
  napi_call_threadsafe_function(reply, text, napi_tsfn_nonblocking);
  napi_release_threadsafe_function(reply, napi_tsfn_release);
  reply = nullptr;
}

static void Fail(NSString* name, NSString* message) {
  Finish(@{@"error" : @{@"name" : name, @"message" : message}});
}

static id current;

API_AVAILABLE(macos(14.4))
static BOOL Roaming(id result) {
  ASAuthorizationPublicKeyCredentialAttachment attachment = ASAuthorizationPublicKeyCredentialAttachmentPlatform;
  if ([result isKindOfClass:[ASAuthorizationPlatformPublicKeyCredentialRegistration class]])
    attachment = static_cast<ASAuthorizationPlatformPublicKeyCredentialRegistration*>(result).attachment;
  if ([result isKindOfClass:[ASAuthorizationPlatformPublicKeyCredentialAssertion class]])
    attachment = static_cast<ASAuthorizationPlatformPublicKeyCredentialAssertion*>(result).attachment;
  return attachment == ASAuthorizationPublicKeyCredentialAttachmentCrossPlatform;
}

API_AVAILABLE(macos(14.4))
@interface NuphosPasskeys
    : NSObject <ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding>
@property(strong) ASAuthorizationController* controller;
@property(strong) NSWindow* window;
@end

@implementation NuphosPasskeys

- (ASPresentationAnchor)presentationAnchorForAuthorizationController:(ASAuthorizationController*)controller {
  return self.window;
}

- (void)authorizationController:(ASAuthorizationController*)controller
    didCompleteWithAuthorization:(ASAuthorization*)authorization {
  if (self != current) return;
  id result = authorization.credential;
  BOOL securityKey =
      [result isKindOfClass:[ASAuthorizationSecurityKeyPublicKeyCredentialRegistration class]] ||
      [result isKindOfClass:[ASAuthorizationSecurityKeyPublicKeyCredentialAssertion class]];
  id<ASPublicKeyCredential> credential = result;
  NSMutableDictionary* body = [@{
    @"id" : Encode(credential.credentialID),
    @"clientDataJSON" : Encode(credential.rawClientDataJSON),
    // A passkey used from a phone is a platform credential with a cross-platform attachment.
    @"attachment" : securityKey || Roaming(result) ? @"cross-platform" : @"platform",
  } mutableCopy];
  if ([result conformsToProtocol:@protocol(ASAuthorizationPublicKeyCredentialRegistration)]) {
    id<ASAuthorizationPublicKeyCredentialRegistration> registration = result;
    body[@"attestationObject"] = Encode(registration.rawAttestationObject);
    body[@"transports"] = securityKey ? @[ @"usb" ] : @[ @"internal", @"hybrid" ];
  } else {
    id<ASAuthorizationPublicKeyCredentialAssertion> assertion = result;
    body[@"authenticatorData"] = Encode(assertion.rawAuthenticatorData);
    body[@"signature"] = Encode(assertion.signature);
    if (assertion.userID.length) body[@"userHandle"] = Encode(assertion.userID);
  }
  Finish(@{@"credential" : body});
}

- (void)authorizationController:(ASAuthorizationController*)controller didCompleteWithError:(NSError*)error {
  if (self != current) return;
  // 1006 is ASAuthorizationErrorMatchedExcludedCredential, absent from older SDKs.
  Fail(error.code == 1006 ? @"InvalidStateError" : @"NotAllowedError",
       @"The operation either timed out or was not allowed.");
}

@end

API_AVAILABLE(macos(14.4))
static NSArray<ASAuthorizationRequest*>* Requests(NSDictionary* input) {
  NSString* rpId = input[@"rpId"];
  NSData* challenge = Decode(input[@"challenge"]);
  ASPublicKeyCredentialClientData* clientData =
      [[ASPublicKeyCredentialClientData alloc] initWithChallenge:challenge origin:input[@"origin"]];
  ASAuthorizationPlatformPublicKeyCredentialProvider* platform =
      [[ASAuthorizationPlatformPublicKeyCredentialProvider alloc] initWithRelyingPartyIdentifier:rpId];
  ASAuthorizationSecurityKeyPublicKeyCredentialProvider* key =
      [[ASAuthorizationSecurityKeyPublicKeyCredentialProvider alloc] initWithRelyingPartyIdentifier:rpId];
  NSMutableArray* platformIds = [NSMutableArray array];
  NSMutableArray* keyIds = [NSMutableArray array];
  for (NSString* each in input[@"credentialIds"]) {
    NSData* credentialID = Decode(each);
    [platformIds addObject:[[ASAuthorizationPlatformPublicKeyCredentialDescriptor alloc]
                               initWithCredentialID:credentialID]];
    [keyIds addObject:[[ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor alloc]
                          initWithCredentialID:credentialID
                                    transports:ASAuthorizationAllSupportedPublicKeyCredentialDescriptorTransports()]];
  }
  NSString* attachment = input[@"attachment"];
  BOOL usePlatform = ![attachment isEqualToString:@"cross-platform"];
  BOOL useKey = ![attachment isEqualToString:@"platform"];
  NSMutableArray<ASAuthorizationRequest*>* requests = [NSMutableArray array];

  if ([input[@"type"] isEqualToString:@"get"]) {
    if (usePlatform) {
      ASAuthorizationPlatformPublicKeyCredentialAssertionRequest* request =
          [platform createCredentialAssertionRequestWithClientData:clientData];
      request.allowedCredentials = platformIds;
      request.userVerificationPreference = input[@"userVerification"];
      [requests addObject:request];
    }
    if (useKey) {
      ASAuthorizationSecurityKeyPublicKeyCredentialAssertionRequest* request =
          [key createCredentialAssertionRequestWithClientData:clientData];
      request.allowedCredentials = keyIds;
      request.userVerificationPreference = input[@"userVerification"];
      [requests addObject:request];
    }
    return requests;
  }

  NSDictionary* user = input[@"user"];
  NSData* userID = Decode(user[@"id"]);
  NSMutableArray* parameters = [NSMutableArray array];
  for (NSNumber* algorithm in input[@"algorithms"]) {
    [parameters addObject:[[ASAuthorizationPublicKeyCredentialParameters alloc]
                              initWithAlgorithm:algorithm.integerValue]];
  }
  // Apple Passwords makes ES256 keys only.
  if (usePlatform && (parameters.count == 0 || [input[@"algorithms"] containsObject:@(-7)])) {
    ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest* request =
        [platform createCredentialRegistrationRequestWithClientData:clientData name:user[@"name"] userID:userID];
    request.userVerificationPreference = input[@"userVerification"];
    request.excludedCredentials = platformIds;
    [requests addObject:request];
  }
  if (useKey) {
    ASAuthorizationSecurityKeyPublicKeyCredentialRegistrationRequest* request =
        [key createCredentialRegistrationRequestWithClientData:clientData
                                                  displayName:user[@"displayName"]
                                                         name:user[@"name"]
                                                       userID:userID];
    request.credentialParameters = parameters.count ? parameters : @[
      [[ASAuthorizationPublicKeyCredentialParameters alloc] initWithAlgorithm:ASCOSEAlgorithmIdentifierES256]
    ];
    request.userVerificationPreference = input[@"userVerification"];
    request.residentKeyPreference = input[@"residentKey"];
    request.attestationPreference = input[@"attestation"];
    request.excludedCredentials = keyIds;
    [requests addObject:request];
  }
  return requests;
}

API_AVAILABLE(macos(14.4))
static void Perform(NuphosPasskeys* passkeys, NSDictionary* input) {
  if (current != passkeys) return;
  // The request carries a page's values, and an uncaught exception would end the app.
  @try {
    NSArray<ASAuthorizationRequest*>* requests = Requests(input);
    if (!requests.count) {
      Fail(@"NotSupportedError", @"No supported authenticator for this request.");
      return;
    }
    passkeys.controller = [[ASAuthorizationController alloc] initWithAuthorizationRequests:requests];
    passkeys.controller.delegate = passkeys;
    passkeys.controller.presentationContextProvider = passkeys;
    [passkeys.controller performRequests];
  } @catch (NSException* exception) {
    NSLog(@"[passkeys] request failed: %@", exception);
    Fail(@"NotAllowedError", @"The passkey request failed.");
  }
}

static void CallJS(napi_env env, napi_value callback, void*, void* data) {
  char* text = static_cast<char*>(data);
  if (env) {
    napi_value receiver, value, result;
    napi_get_undefined(env, &receiver);
    napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &value);
    napi_call_function(env, receiver, callback, 1, &value, &result);
  }
  free(text);
}

static napi_value Supported(napi_env env, napi_callback_info) {
  bool supported = false;
  if (@available(macOS 14.4, *)) {
    SecTaskRef task = SecTaskCreateFromSelf(nullptr);
    if (task) {
      CFTypeRef value = SecTaskCopyValueForEntitlement(
          task, CFSTR("com.apple.developer.web-browser.public-key-credential"), nullptr);
      supported = value == kCFBooleanTrue;
      if (value) CFRelease(value);
      CFRelease(task);
    }
  }
  napi_value result;
  napi_get_boolean(env, supported, &result);
  return result;
}

// request(nativeWindowHandle, requestJson, done)
static napi_value Request(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  void* handle = nullptr;
  size_t handleLength = 0;
  size_t length = 0;
  if (argc != 3 || napi_get_buffer_info(env, args[0], &handle, &handleLength) != napi_ok ||
      handleLength != sizeof(void*) || napi_get_value_string_utf8(env, args[1], nullptr, 0, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Expected a window handle, a request and a callback");
    return nullptr;
  }
  NSMutableData* text = [NSMutableData dataWithLength:length + 1];
  napi_get_value_string_utf8(env, args[1], static_cast<char*>(text.mutableBytes), length + 1, &length);
  text.length = length;
  NSDictionary* input = [NSJSONSerialization JSONObjectWithData:text options:0 error:nil];

  Fail(@"NotAllowedError", @"Replaced by another passkey request.");
  napi_value name;
  napi_create_string_utf8(env, "Passkey", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, args[2], nullptr, name, 1, 1, nullptr, nullptr, nullptr, CallJS,
                                      &reply) != napi_ok)
    return nullptr;
  if (![input isKindOfClass:[NSDictionary class]]) {
    Fail(@"NotAllowedError", @"The passkey request failed.");
    return nullptr;
  }

  if (@available(macOS 14.4, *)) {
    NuphosPasskeys* passkeys = [[NuphosPasskeys alloc] init];
    passkeys.window = (*reinterpret_cast<NSView* __unsafe_unretained*>(handle)).window;
    current = passkeys;
    ASAuthorizationWebBrowserPublicKeyCredentialManager* manager =
        [[ASAuthorizationWebBrowserPublicKeyCredentialManager alloc] init];
    if (manager.authorizationStateForPlatformCredentials ==
        ASAuthorizationWebBrowserPublicKeyCredentialManagerAuthorizationStateNotDetermined) {
      // Asks once to let the app use saved passkeys. A refusal still leaves security keys.
      [manager requestAuthorizationForPublicKeyCredentials:^(
                   ASAuthorizationWebBrowserPublicKeyCredentialManagerAuthorizationState) {
        dispatch_async(dispatch_get_main_queue(), ^{
          Perform(passkeys, input);
        });
      }];
    } else {
      Perform(passkeys, input);
    }
  } else {
    Fail(@"NotSupportedError", @"Passkeys need macOS 14.4 or later.");
  }
  return nullptr;
}

static napi_value Cancel(napi_env, napi_callback_info) {
  if (@available(macOS 14.4, *)) {
    ASAuthorizationController* controller = static_cast<NuphosPasskeys*>(current).controller;
    current = nil;
    [controller cancel];
  }
  Fail(@"NotAllowedError", @"The operation was cancelled.");
  return nullptr;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"supported", nullptr, Supported, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"request", nullptr, Request, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"cancel", nullptr, Cancel, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 3, methods);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
