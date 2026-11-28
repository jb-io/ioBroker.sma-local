import axios from 'axios';
import type SmaDevice from '../../src/SmaDevice';

/** A request as it reached the (fake) network layer. */
export interface RecordedRequest {
    /** HTTP method in upper case */
    method: string;
    /** Path including the query string, as axios would send it (relative to the base URL). */
    url: string;
    /** Path without query string. */
    path: string;
    /** Parsed query string */
    query: URLSearchParams;
    /** Request body, JSON parsed where possible. */
    data: unknown;
    /** Authorization header */
    authorization: string | undefined;
    /** Content-Type header */
    contentType: string | undefined;
}

/** What a route answers. */
export interface FakeResponse {
    /** HTTP status, 200 if omitted */
    status?: number;
    /** Response body */
    data: unknown;
}

/** Answers a request, or returns undefined for a 404. */
export type Route = (request: RecordedRequest) => FakeResponse | undefined;

/**
 * Replaces the network layer of a device's axios client. The interceptors of the device stay
 * in place, so login, re-authentication and the session handling run as in production.
 *
 * @param device the device under test
 * @param route answers the requests
 * @returns all requests in the order they were sent
 */
export function installTransport(device: SmaDevice, route: Route): RecordedRequest[] {
    const requests: RecordedRequest[] = [];
    const client = (device as unknown as { _client: axios.AxiosInstance })._client;

    client.defaults.adapter = config => {
        const url = new URL(config.url ?? '', 'https://device.invalid');
        let data: unknown = config.data;
        if (typeof data === 'string') {
            try {
                data = JSON.parse(data);
            } catch {
                // keep the raw string, e.g. a form encoded body
            }
        }
        const request: RecordedRequest = {
            method: (config.method ?? 'get').toUpperCase(),
            url: config.url ?? '',
            path: url.pathname,
            query: url.searchParams,
            data,
            authorization: header(config.headers, 'Authorization'),
            contentType: header(config.headers, 'Content-Type'),
        };
        requests.push(request);

        const answer = route(request) ?? { status: 404, data: 'not found' };
        const response: axios.AxiosResponse = {
            status: answer.status ?? 200,
            statusText: '',
            data: answer.data,
            headers: {},
            config,
        };
        if (response.status >= 400) {
            return Promise.reject(new axios.AxiosError(
                `Request failed with status code ${response.status}`,
                axios.AxiosError.ERR_BAD_REQUEST,
                config,
                null,
                response,
            ));
        }
        return Promise.resolve(response);
    };

    return requests;
}

/**
 * @param headers request headers
 * @param name header name (case-insensitive)
 * @returns the header value as string, if set
 */
function header(headers: axios.InternalAxiosRequestConfig['headers'], name: string): string | undefined {
    const value = headers.get(name);
    return value === null || value === undefined || value === false ? undefined : String(value);
}
