import Foundation
import Security

/// The public app never sends a stored secret over HTTP or across a redirect.
enum GatewayLogin {
    enum Failure: Error { case keychain, invalid, unavailable }
    private static let service = "com.qiushan.routedeck.gateway"
    private static func query(_ url:URL?=nil) -> [String:Any] {
        var item:[String:Any]=[kSecClass as String:kSecClassGenericPassword,
                              kSecAttrService as String:service,kSecAttrSynchronizable as String:false]
        if let url { item[kSecAttrAccount as String]=url.absoluteString }
        return item
    }
    static func read(for url:URL) throws -> String? {
        guard url.scheme=="https" else { return nil }
        var item=query(url)
        item[kSecReturnData as String]=true
        var value:CFTypeRef?
        let status=SecItemCopyMatching(item as CFDictionary,&value)
        if status==errSecItemNotFound {return nil}
        guard status==errSecSuccess, let data=value as? Data,
            let password=String(data:data,encoding:.utf8) else { throw Failure.keychain }
        return password
    }
    static func save(_ password:String,for url:URL) throws {
        guard url.scheme=="https" else { throw Failure.unavailable }
        let key=query(url)
        let values=[kSecValueData as String:Data(password.utf8)]
        let item=key.merging(values) { _,v in v }
        var status=SecItemAdd(item as CFDictionary,nil)
        if status==errSecDuplicateItem {status=SecItemUpdate(key as CFDictionary,values as CFDictionary)}
        guard status==errSecSuccess else {throw Failure.keychain}
    }
    static func forgetAll() throws {
        let status=SecItemDelete(query() as CFDictionary)
        guard status==errSecSuccess || status==errSecItemNotFound else {throw Failure.keychain}
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session:URLSession, task:URLSessionTask, willPerformHTTPRedirection response:HTTPURLResponse,
                        newRequest request:URLRequest, completionHandler:@escaping (URLRequest?)->Void) {
            completionHandler(nil)
        }
    }
    static func authenticate(_ password:String,for url:URL,
                             completion:@escaping (Result<HTTPCookie,Error>)->Void) {
        guard url.scheme=="https", GatewayEndpoint.parse(url.absoluteString)==url else {
            completion(.failure(Failure.unavailable));return
        }
        let config=URLSessionConfiguration.ephemeral
        config.httpCookieStorage=nil
        config.urlCredentialStorage=nil
        config.urlCache=nil
        let client=URLSession(configuration:config,delegate:NoRedirect(),delegateQueue:nil)
        var request=URLRequest(url:url.appendingPathComponent("api/login"),timeoutInterval:10)
        request.httpMethod="POST"
        request.setValue(String(url.absoluteString.dropLast()),forHTTPHeaderField:"Origin")
        request.setValue("application/json",forHTTPHeaderField:"Content-Type")
        request.httpBody=try? JSONSerialization.data(withJSONObject:["password":password])
        client.dataTask(with:request){data,response,_ in
            defer { client.finishTasksAndInvalidate() }
            guard let http=response as? HTTPURLResponse,matchesOrigin(http.url,url) else {
                completion(.failure(Failure.unavailable));return
            }
            if http.statusCode==401 {completion(.failure(Failure.invalid));return}
            guard http.statusCode==200,let data,
                  let result=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
                  result["authenticated"] as? Bool==true,
                  let raw=http.value(forHTTPHeaderField:"Set-Cookie"),
                  let cookie=HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":raw],for:url).first,
                  cookie.name=="gateway_session", cookie.isHTTPOnly, cookie.domain==url.host,
                  cookie.path=="/", !cookie.value.isEmpty, var props=cookie.properties else {
                completion(.failure(Failure.unavailable));return
            }
            props[.secure]="TRUE"
            guard let secure=HTTPCookie(properties:props),secure.isSecure else {
                completion(.failure(Failure.unavailable));return
            }
            completion(.success(secure))
        }.resume()
    }
}
