import axios, { AxiosError } from 'axios';
import { twitterConfig, sleep } from './utils';
import dotenv from 'dotenv';
import { Tweet } from './types/tweet';
import AppError from './error';

dotenv.config();

interface GetPostsParams {
    userName: string;
    cursor?: string | null;
}

interface GetPostsResponse {
    code: number;
    status: 'success' | 'error';
    msg: string;
    data: {
        tweets: Tweet[];
    };
    has_next_page: boolean;
    next_cursor: string;
}

function isRecent(time: Date) {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return time > yesterday;
}

export default async function getRecentTweets(userName: string) {
    const { base, key } = twitterConfig();
    const seenCursors = new Set<string>();
    const maxRetries = 3;
    const params: GetPostsParams = {
        userName,
    };
    let cursor = null;
    const seenIds = new Set<string>();
    const recentTweets: Tweet[] = [];
    while (true) {
        if (cursor) params.cursor = cursor;
        let retryCount = 0;
        while (retryCount < maxRetries) {
            try {
                const { data } = await axios.get<GetPostsResponse>(`${base}/twitter/user/last_tweets`, {
                    headers: { 'X-API-Key': key },
                    params,
                    maxRedirects: 0,
                    timeout: 5000,
                });
                if (data.code !== 0 || data.status !== 'success') {
                    throw new AppError(
                        `Twitter API response error: ${data.msg || 'Twitter API error'}`,
                        'TWITTER_API_ERROR'
                    );
                }
                const currentPageTweets = data.data.tweets || [];
                const hasNextPage = data.has_next_page;
                cursor = data.next_cursor || null;

                // TODO: retry if currentPageTweets is empty
                console.log(
                    `Fetched ${currentPageTweets.length} tweets from ${userName}`
                );

                //  Only add tweets from the last 24 hours to recentTweets.
                for (const tweet of currentPageTweets) {
                    if (isRecent(new Date(tweet.createdAt))) {
                        if (seenIds.has(tweet.id)) continue;
                        seenIds.add(tweet.id);
                        const simplifiedTweet: Tweet = {
                            id: tweet.id,
                            url: tweet.url,
                            text: tweet.text,
                            quoted_tweet: tweet.quoted_tweet
                                ? {
                                      id: tweet.quoted_tweet.id,
                                      url: tweet.quoted_tweet.url,
                                      text: tweet.quoted_tweet.text,
                                      createdAt: tweet.quoted_tweet.createdAt,
                                      quoted_tweet: null,
                                  }
                                : null,
                            createdAt: tweet.createdAt,
                        };
                        recentTweets.push(simplifiedTweet);
                    } else {
                        // If we encounter a tweet older than 24 hours, we can stop fetching more.
                        console.log(
                            'Encountered a tweet older than 24 hours, stopping fetch.'
                        );
                        return recentTweets;
                    }
                }

                // If no more pages, we're done
                if (!hasNextPage || !cursor || seenCursors.has(cursor)) {
                    console.log(`Reached end of ${userName}'s tweets`);
                    return recentTweets;
                }
                // Add small delay to be respectful to the API
                seenCursors.add(cursor);
                await sleep(500);
                break; // Exit retry loop on success
            } catch (error) {
                if (error instanceof AxiosError) {
                    if (error.response?.status === 410) {
                        throw new AppError(
                            'X endpoint retired (410). Check X_READ_ORIGIN and X_READ_KEY.',
                            'TWITTER_API_ERROR'
                        );
                    }
                    if (error.response?.status === 401) {
                        console.error('Authentication failed. Check the selected X service key.');
                        throw new AppError(
                            'Authentication failed. Check the selected X service key.',
                            'TWITTER_AUTH_ERROR'
                        );
                    } else if (error.response?.status === 429) {
                        console.warn(
                            'Rate limit exceeded. Waiting before retry...'
                        );
                        await sleep(1000);
                    } else {
                        console.error(`Axios error: ${error.message}`);
                    }
                }
                retryCount++;
                if (retryCount >= maxRetries) {
                    console.log(
                        `Failed to fetch tweets after ${maxRetries} attempts`
                    );
                    // throw new AppError(
                    //     `Failed to fetch tweets after ${maxRetries} attempts`,
                    //     'TWITTER_API_ERROR'
                    // );
                    return recentTweets;
                }
            }
        }
    }
}
