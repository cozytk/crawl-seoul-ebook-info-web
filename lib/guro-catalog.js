import { get } from 'node:https';
import { Readable } from 'node:stream';
import { getCACertificates } from 'node:tls';

const catalogOrigin = 'https://ebook.guro.go.kr';
// Guro's server currently omits the public intermediate in its TLS handshake.
// DigiCert repository: https://cacerts.digicert.com/ThawteTLSRSACAG1.crt.pem
// SHA-256: 4B:CC:5E:23:4F:E8:1E:DE:4E:AF:88:3A:A1:9C:31:33:5B:0B:26:E8:5E:06:6B:99:45:E4:CB:61:53:EB:20:C2
const issuer = `
-----BEGIN CERTIFICATE-----
MIIEizCCA3OgAwIBAgIQCQ7oxd5b+mLSri/3CXxIVzANBgkqhkiG9w0BAQsFADBh
MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
d3cuZGlnaWNlcnQuY29tMSAwHgYDVQQDExdEaWdpQ2VydCBHbG9iYWwgUm9vdCBH
MjAeFw0xNzExMDIxMjI0MjVaFw0yNzExMDIxMjI0MjVaMF4xCzAJBgNVBAYTAlVT
MRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMxGTAXBgNVBAsTEHd3dy5kaWdpY2VydC5j
b20xHTAbBgNVBAMTFFRoYXd0ZSBUTFMgUlNBIENBIEcxMIIBIjANBgkqhkiG9w0B
AQEFAAOCAQ8AMIIBCgKCAQEAxjngmPhVetC0b/ozbYJdzOBUA1sMog47030cAP+P
23ANUN8grXECL8NhDEF4F1R9tL0wY0mczHaR0a7lYanlxtwWo1s2uGnnyDs6mOCs
66ew2w3YETr6Tb14xgjpu1gGFtAeewaikO9Fud8hxGJTSwn8xeNkfKVWpD2L4vFN
36FNgxeilK6aE4ykgGAzNlokTp6hNOLAYpDySdLAPKzuJSQ7JCEZ6O+SDKywIdXL
oMTnpxuBKGSG88NWTo3CHCOGmQECia2yqdPDjgLqnEiYNjwQL8uMqj8rOvlMgviB
cHA7xty+7/uYLN6ZS7Vq1/F/lVhVOf5ej6jZdmB85szFbQIDAQABo4IBQDCCATww
HQYDVR0OBBYEFKWM/jLM6w8s1BnGCLgAJIhdw8W3MB8GA1UdIwQYMBaAFE4iVCAY
lebjbuYP+vq5Eu0GF485MA4GA1UdDwEB/wQEAwIBhjAdBgNVHSUEFjAUBggrBgEF
BQcDAQYIKwYBBQUHAwIwEgYDVR0TAQH/BAgwBgEB/wIBADA0BggrBgEFBQcBAQQo
MCYwJAYIKwYBBQUHMAGGGGh0dHA6Ly9vY3NwLmRpZ2ljZXJ0LmNvbTBCBgNVHR8E
OzA5MDegNaAzhjFodHRwOi8vY3JsMy5kaWdpY2VydC5jb20vRGlnaUNlcnRHbG9i
YWxSb290RzIuY3JsMD0GA1UdIAQ2MDQwMgYEVR0gADAqMCgGCCsGAQUFBwIBFhxo
dHRwczovL3d3dy5kaWdpY2VydC5jb20vQ1BTMA0GCSqGSIb3DQEBCwUAA4IBAQC6
km0KA4sTb2VYpEBm/uL2HL/pZX9B7L/hbJ4NcoBe7V56oCnt7aeIo8sMjCRWTCWZ
D1dY0+2KZOC1dKj8d1VXXAtnjytDDuPPf6/iow0mYQTO/GAg/MLyL6CDm3FzDB8V
tsH/aeMgP6pgD1XQqz+haDnfnJTKBuxhcpnx3Adbleue/QnPf1hHYa8L+Rv8Pi5U
h4V9FwHOfphdMXOxi14OqmsiTbc5cOs9/uukH+YVsuFdWTna6IVw1qh+tEtyH16R
vmi7pkqyZYULOPMIE7avrljVVBZuikwARtY8tCVV6Pp9l3VeagBqb2ffgqNJt3C0
TYNYQI+BXG1R1cABlold
-----END CERTIFICATE-----
`;

export function fetchGuroPublicSearch(url, { headers, signal } = {}) {
  const target = new URL(url);
  if (target.origin !== catalogOrigin || target.username || target.password || target.pathname !== '/elibrary-front/search/searchList.ink') {
    throw new TypeError('Unsupported Guro public catalogue URL.');
  }
  const inputHeaders = new Headers(headers);
  const publicHeaders = { 'Accept-Encoding': 'identity' };
  for (const key of ['accept', 'accept-language', 'user-agent']) {
    if (inputHeaders.has(key)) publicHeaders[key] = inputHeaders.get(key);
  }
  return new Promise((resolve, reject) => {
    // Use the standard trusted roots and complete the certificate chain for this
    // one origin only. Normal hostname/signature/expiration verification stays on.
    const request = get(target, {
      ca: [...getCACertificates('default'), issuer], rejectUnauthorized: true,
      headers: publicHeaders, signal
    }, message => {
      try {
        const status = message.statusCode;
        if (status < 200 || status >= 300 || status === 204 || status === 205) {
          // Do not follow redirects; no authenticated requests go through this adapter.
          message.resume();
          resolve(new Response(null, { status, headers: message.headers }));
          return;
        }
        resolve(new Response(Readable.toWeb(message), { status, headers: message.headers }));
      } catch (error) {
        message.destroy();
        reject(error);
      }
    });
    request.on('error', reject);
  });
}
