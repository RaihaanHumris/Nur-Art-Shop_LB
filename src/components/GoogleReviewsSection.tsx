import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  APIProvider,
  APILoadingStatus,
  useApiLoadingStatus,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { ArrowUpRight, ChevronLeft, ChevronRight, Star } from './Icons';
import { Language, STORE_INFO, UI_COPY } from '../data/lookbookData';

export interface LiveGoogleReview {
  id: string;
  authorName: string;
  authorUri?: string;
  authorPhotoUri?: string;
  rating: number;
  text: string;
  relativePublishTimeDescription: string;
}

export interface LivePlaceReviewsPayload {
  displayName?: string;
  rating: number | null;
  userRatingCount: number | null;
  googleMapsUri?: string;
  reviews: LiveGoogleReview[];
}

interface GoogleReviewsSectionProps {
  lang: Language;
  onStatsLoaded?: (stats: {
    rating: number | null;
    userRatingCount: number | null;
    googleMapsUri?: string;
  }) => void;
}

const GOOGLE_MAPS_API_KEY =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GOOGLE_MAPS_API_KEY) || '';

// Session-only in-memory cache per language to avoid duplicate Places API calls on re-renders
const reviewsMemoryCache: Record<string, LivePlaceReviewsPayload> = {};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'GM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function isQuotaOrAuthError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
      ? err
      : JSON.stringify(err ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('resource_exhausted') ||
    lower.includes('over_query_limit') ||
    lower.includes('overquotamaperror') ||
    lower.includes('quotaexceedederror') ||
    lower.includes('429') ||
    lower.includes('quota')
  );
}

interface ReviewerAvatarProps {
  name: string;
  photoUri?: string;
  accentClass: string;
}

const ReviewerAvatar: React.FC<ReviewerAvatarProps> = ({
  name,
  photoUri,
  accentClass,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (photoUri && !imgFailed) {
    return (
      <img
        src={photoUri}
        alt={name}
        width={32}
        height={32}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="w-8 h-8 rounded-full object-cover border border-[#DCD3C4] shrink-0"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`w-8 h-8 rounded-full text-[#F5F0E6] flex items-center justify-center font-serif text-xs font-bold shrink-0 ${accentClass}`}
    >
      {getInitials(name)}
    </div>
  );
};

interface PlacesReviewFetcherProps {
  lang: Language;
  retryToken: number;
  onData: (data: LivePlaceReviewsPayload) => void;
  onError: (msg: string) => void;
}

const PlacesReviewFetcher: React.FC<PlacesReviewFetcherProps> = ({
  lang,
  retryToken,
  onData,
  onError,
}) => {
  const placesLib = useMapsLibrary('places');
  const apiStatus = useApiLoadingStatus();

  useEffect(() => {
    if (apiStatus === APILoadingStatus.AUTH_FAILURE) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      onError('auth_failure');
    } else if (apiStatus === APILoadingStatus.FAILED) {
      onError('load_failed');
    }
  }, [apiStatus, onError]);

  useEffect(() => {
    if (!placesLib) return;

    const cacheKey = lang;
    if (retryToken === 0 && reviewsMemoryCache[cacheKey]) {
      onData(reviewsMemoryCache[cacheKey]);
      return;
    }

    let cancelled = false;

    async function fetchRealGoogleReviews() {
      try {
        // Places API (New): Place.searchByText + place.fetchFields
        // Ref: https://developers.google.com/maps/documentation/javascript/place-search?utm_campaign=gmp_mcp_codeassist_v1_aistudio
        const searchRequest = {
          textQuery: 'Toko oleh oleh dan souvenir labuan bajo NUR ART SHOP',
          fields: ['id', 'displayName', 'location', 'rating', 'userRatingCount', 'googleMapsURI'],
          locationBias: {
            center: { lat: STORE_INFO.lat, lng: STORE_INFO.lng },
            radius: 1500,
          },
          language: lang === 'id' ? 'id' : 'en',
          region: 'ID',
          maxResultCount: 3,
          internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
        } as google.maps.places.SearchByTextRequest;

        const response = await placesLib!.Place.searchByText(searchRequest);
        const places = response?.places;

        if (cancelled) return;

        if (!Array.isArray(places) || places.length === 0) {
          onData({
            rating: null,
            userRatingCount: null,
            googleMapsUri: STORE_INFO.googleReviewsUrl,
            reviews: [],
          });
          return;
        }

        const matchedPlace =
          places.find((p) => (p.displayName || '').toLowerCase().includes('nur art')) ||
          places[0];

        await matchedPlace.fetchFields({
          fields: ['displayName', 'rating', 'userRatingCount', 'reviews', 'googleMapsURI'],
        });

        if (cancelled) return;

        const rawReviews = Array.isArray(matchedPlace.reviews) ? matchedPlace.reviews : [];
        const normalizedReviews: LiveGoogleReview[] = rawReviews.map((rev, idx) => {
          const authorName =
            rev.authorAttribution?.displayName?.trim() ||
            (lang === 'id' ? 'Pengunjung Google Maps' : 'Google Maps Visitor');
          return {
            id: `${authorName}-${rev.relativePublishTimeDescription || idx}-${idx}`,
            authorName,
            authorUri: rev.authorAttribution?.uri || undefined,
            authorPhotoUri: rev.authorAttribution?.photoURI || undefined,
            rating: typeof rev.rating === 'number' ? rev.rating : 5,
            text: typeof rev.text === 'string' ? rev.text.trim() : '',
            relativePublishTimeDescription: rev.relativePublishTimeDescription || '',
          };
        });

        const payload: LivePlaceReviewsPayload = {
          displayName: matchedPlace.displayName || STORE_INFO.name,
          rating: typeof matchedPlace.rating === 'number' ? matchedPlace.rating : null,
          userRatingCount:
            typeof matchedPlace.userRatingCount === 'number'
              ? matchedPlace.userRatingCount
              : null,
          googleMapsUri: matchedPlace.googleMapsURI || STORE_INFO.googleReviewsUrl,
          reviews: normalizedReviews,
        };

        reviewsMemoryCache[cacheKey] = payload;
        onData(payload);
      } catch (err) {
        if (cancelled) return;
        console.error('Failed to load Google Maps reviews via Places API (New):', err);
        if (isQuotaOrAuthError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        onError('fetch_error');
      }
    }

    void fetchRealGoogleReviews();

    return () => {
      cancelled = true;
    };
  }, [placesLib, lang, retryToken, onData, onError]);

  return null;
};

export const GoogleReviewsSection: React.FC<GoogleReviewsSectionProps> = ({
  lang,
  onStatsLoaded,
}) => {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [shouldLoadApi, setShouldLoadApi] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [data, setData] = useState<LivePlaceReviewsPayload | null>(null);
  const [activeReviewIndex, setActiveReviewIndex] = useState(0);
  const [retryToken, setRetryToken] = useState(0);

  // Lazy-activate Places API only when user scrolls near #ulasan (preserves LCP & quota)
  useEffect(() => {
    if (shouldLoadApi) return;
    if (!GOOGLE_MAPS_API_KEY) {
      setStatus('error');
      return;
    }

    const target = sectionRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') {
      setShouldLoadApi(true);
      setStatus('loading');
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoadApi(true);
          setStatus('loading');
          observer.disconnect();
        }
      },
      { rootMargin: '700px 0px' }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [shouldLoadApi]);

  const handleData = useCallback(
    (payload: LivePlaceReviewsPayload) => {
      setData(payload);
      setStatus('loaded');
      setActiveReviewIndex(0);
      if (onStatsLoaded) {
        onStatsLoaded({
          rating: payload.rating,
          userRatingCount: payload.userRatingCount,
          googleMapsUri: payload.googleMapsUri,
        });
      }
    },
    [onStatsLoaded]
  );

  const handleError = useCallback(() => {
    setStatus('error');
  }, []);

  const handleRetry = () => {
    setStatus('loading');
    setRetryToken((prev) => prev + 1);
  };

  const reviews = data?.reviews ?? [];
  const mapsUrl = data?.googleMapsUri || STORE_INFO.googleReviewsUrl;
  const formattedRating = data?.rating != null ? data.rating.toFixed(1) : null;
  const reviewCount = data?.userRatingCount ?? null;

  const handlePrevReview = () => {
    if (reviews.length === 0) return;
    setActiveReviewIndex((prev) => (prev === 0 ? reviews.length - 1 : prev - 1));
  };

  const handleNextReview = () => {
    if (reviews.length === 0) return;
    setActiveReviewIndex((prev) => (prev === reviews.length - 1 ? 0 : prev + 1));
  };

  return (
    <section
      id="ulasan"
      ref={sectionRef}
      className="py-10 lg:py-28 bg-[#EAE3D5] border-t border-[#DCD3C4]"
    >
      {/* Mount Google Maps Places API provider lazily on client */}
      {shouldLoadApi && GOOGLE_MAPS_API_KEY && (
        <APIProvider apiKey={GOOGLE_MAPS_API_KEY} region="ID">
          <PlacesReviewFetcher
            lang={lang}
            retryToken={retryToken}
            onData={handleData}
            onError={handleError}
          />
        </APIProvider>
      )}

      {/* ===================================================================
          MOBILE LIVE GOOGLE MAPS REVIEWS (< lg)
         =================================================================== */}
      <div className="lg:hidden max-w-xl mx-auto px-4">
        <div className="flex items-end justify-between mb-4 gap-3">
          <div>
            <div className="flex items-center gap-1 text-[#8F3F22] mb-1">
              {[...Array(5)].map((_, i) => (
                <Star key={i} className="w-3.5 h-3.5 fill-[#8F3F22]" />
              ))}
              <span className="text-xs font-bold text-[#2B2520] ml-1 tabular-nums">
                {formattedRating
                  ? `${formattedRating} / 5.0`
                  : lang === 'id'
                  ? 'Google Maps'
                  : 'Google Maps'}
              </span>
            </div>
            <h2 className="font-serif text-2xl font-medium text-[#2B2520]">
              {lang === 'id' ? 'Ulasan Asli Google Maps' : 'Live Google Maps Reviews'}
            </h2>
          </div>

          <a
            href={mapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-block py-2 px-1 text-[10px] font-bold uppercase tracking-wider text-[#1C4B52] underline shrink-0"
          >
            {reviewCount != null
              ? lang === 'id'
                ? `${reviewCount} Ulasan`
                : `${reviewCount} Reviews`
              : lang === 'id'
              ? 'Lihat di Maps'
              : 'View on Maps'}
          </a>
        </div>

        {(status === 'idle' || status === 'loading') && (
          <div className="flex gap-3.5 overflow-x-auto no-scrollbar pb-2 -mx-4 px-4">
            {[0, 1].map((skeletonIdx) => (
              <div
                key={skeletonIdx}
                className="shrink-0 w-[280px] bg-[#F5F0E6] border border-[#D8CEBE] p-4 rounded-[2px] animate-pulse"
              >
                <div className="h-3 w-24 bg-[#DCD3C4] rounded mb-3" />
                <div className="space-y-2 mb-4">
                  <div className="h-3 w-full bg-[#DCD3C4]/80 rounded" />
                  <div className="h-3 w-5/6 bg-[#DCD3C4]/80 rounded" />
                  <div className="h-3 w-2/3 bg-[#DCD3C4]/80 rounded" />
                </div>
                <div className="pt-2.5 border-t border-[#D8CEBE] flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-[#DCD3C4]" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-3 w-24 bg-[#DCD3C4] rounded" />
                    <div className="h-2.5 w-16 bg-[#DCD3C4]/70 rounded" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {status === 'loaded' && reviews.length > 0 && (
          <div className="flex gap-3.5 overflow-x-auto snap-x snap-mandatory no-scrollbar pb-2 -mx-4 px-4">
            {reviews.map((rev, idx) => (
              <article
                key={rev.id}
                className="snap-center shrink-0 w-[285px] bg-[#F5F0E6] border border-[#D8CEBE] p-4 rounded-[2px] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div
                      role="img"
                      aria-label={`${rev.rating} / 5`}
                      className="flex items-center gap-0.5 text-[#8F3F22]"
                    >
                      {[...Array(5)].map((_, i) => (
                        <Star
                          key={i}
                          className={`w-3 h-3 ${
                            i < Math.round(rev.rating)
                              ? 'fill-[#8F3F22] text-[#8F3F22]'
                              : 'text-[#C8BDAE]'
                          }`}
                        />
                      ))}
                    </div>
                    {rev.relativePublishTimeDescription && (
                      <span className="text-[10px] text-[#574D44]">
                        {rev.relativePublishTimeDescription}
                      </span>
                    )}
                  </div>
                  <p className="font-serif italic text-sm text-[#2B2520] leading-relaxed mb-3">
                    {rev.text
                      ? `“${rev.text}”`
                      : lang === 'id'
                      ? `Memberikan rating ${rev.rating} bintang di Google Maps.`
                      : `Left a ${rev.rating}-star rating on Google Maps.`}
                  </p>
                </div>

                <div className="flex items-center gap-2.5 pt-2.5 border-t border-[#D8CEBE]">
                  <ReviewerAvatar
                    name={rev.authorName}
                    photoUri={rev.authorPhotoUri}
                    accentClass={idx % 2 === 0 ? 'bg-[#1C4B52]' : 'bg-[#8F3F22]'}
                  />
                  <div className="min-w-0">
                    {rev.authorUri ? (
                      <a
                        href={rev.authorUri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-semibold text-[#2B2520] hover:text-[#8F3F22] underline-offset-2 hover:underline block truncate"
                      >
                        {rev.authorName}
                      </a>
                    ) : (
                      <p className="text-xs font-semibold text-[#2B2520] truncate">
                        {rev.authorName}
                      </p>
                    )}
                    <p className="text-[10px] text-[#574D44]">Google Maps</p>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}

        {(status === 'error' || (status === 'loaded' && reviews.length === 0)) && (
          <div className="bg-[#F5F0E6] border border-[#D8CEBE] rounded-[2px] p-5 text-center">
            <p className="font-serif text-base text-[#2B2520]">
              {lang === 'id'
                ? 'Ulasan pengunjung tersedia langsung di profil Google Maps resmi kami.'
                : 'Verified visitor reviews are available directly on our official Google Maps profile.'}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <a
                href={mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#1C4B52] text-[#F5F0E6] text-xs font-semibold rounded-[2px]"
              >
                <span>{UI_COPY.reviews.viewAllMapsBtn[lang]}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              {status === 'error' && GOOGLE_MAPS_API_KEY && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="px-4 py-2.5 border border-[#DCD3C4] text-[#2B2520] text-xs font-semibold rounded-[2px] cursor-pointer"
                >
                  {lang === 'id' ? 'Muat Ulang' : 'Retry'}
                </button>
              )}
            </div>
          </div>
        )}

        <p className="mt-3 text-[10px] text-[#574D44] text-center">
          {lang === 'id'
            ? 'Sumber: Google Maps (Places API)'
            : 'Source: Google Maps (Places API)'}
        </p>
      </div>

      {/* ===================================================================
          DESKTOP LIVE GOOGLE MAPS REVIEWS (lg+)
         =================================================================== */}
      <div className="hidden lg:block max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8 pb-10 border-b border-[#DCD3C4]">
          <div className="max-w-2xl">
            <p className="text-xs tracking-[0.15em] uppercase font-semibold text-[#8F3F22]">
              {UI_COPY.reviews.overline[lang]}
            </p>
            <h2 className="font-serif text-3xl sm:text-4xl lg:text-[40px] font-semibold text-[#2B2520] leading-[1.2] mt-2 [text-wrap:balance]">
              {UI_COPY.reviews.title[lang]}
            </h2>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6 p-5 bg-[#F5F0E6] border border-[#DCD3C4] rounded-[4px]">
            <div className="flex items-baseline gap-2">
              <span className="font-serif text-4xl font-semibold text-[#2B2520] tabular-nums">
                {formattedRating ?? '—'}
              </span>
              <span className="text-sm text-[#574D44] tabular-nums">/ 5.0</span>
            </div>
            <div>
              <div
                role="img"
                className="flex items-center gap-1 text-[#8F3F22]"
                aria-label={
                  formattedRating
                    ? `${formattedRating} out of 5 stars`
                    : 'Google Maps rating'
                }
              >
                {[...Array(5)].map((_, i) => (
                  <Star
                    key={i}
                    className={`w-4 h-4 ${
                      data?.rating != null && i >= Math.round(data.rating)
                        ? 'text-[#C8BDAE]'
                        : 'fill-[#8F3F22] text-[#8F3F22]'
                    }`}
                  />
                ))}
              </div>
              <p className="text-xs text-[#574D44] mt-1">
                {reviewCount != null
                  ? lang === 'id'
                    ? `Berdasarkan ${reviewCount} ulasan asli terverifikasi di Google Maps`
                    : `Based on ${reviewCount} verified Google Maps reviews`
                  : lang === 'id'
                  ? 'Memuat data ulasan langsung dari Google Maps…'
                  : 'Loading live review summary from Google Maps…'}
              </p>
            </div>
          </div>
        </div>

        {(status === 'idle' || status === 'loading') && (
          <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
            {[0, 1, 2, 3].map((skeletonIdx) => (
              <div
                key={skeletonIdx}
                className="p-6 sm:p-8 bg-[#F5F0E6] border border-[#DCD3C4] rounded-[4px] animate-pulse"
              >
                <div className="flex justify-between mb-4">
                  <div className="h-3.5 w-28 bg-[#DCD3C4] rounded" />
                  <div className="h-3.5 w-24 bg-[#DCD3C4]/80 rounded" />
                </div>
                <div className="space-y-2.5 my-5">
                  <div className="h-4 w-full bg-[#DCD3C4]/80 rounded" />
                  <div className="h-4 w-11/12 bg-[#DCD3C4]/80 rounded" />
                  <div className="h-4 w-3/4 bg-[#DCD3C4]/80 rounded" />
                </div>
                <div className="pt-4 border-t border-[#DCD3C4] flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-[#DCD3C4]" />
                  <div className="space-y-1.5">
                    <div className="h-3.5 w-32 bg-[#DCD3C4] rounded" />
                    <div className="h-3 w-24 bg-[#DCD3C4]/70 rounded" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {status === 'loaded' && reviews.length > 0 && (
          <>
            <div className="mt-10 flex items-center justify-between">
              <p className="text-xs uppercase tracking-[0.14em] text-[#574D44] font-semibold">
                {lang === 'id'
                  ? `Menampilkan ${reviews.length} Ulasan Asli Google Maps (${activeReviewIndex + 1} dari ${reviews.length})`
                  : `Showing ${reviews.length} Live Google Maps Reviews (${activeReviewIndex + 1} of ${reviews.length})`}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrevReview}
                  aria-label={lang === 'id' ? 'Ulasan sebelumnya' : 'Previous review'}
                  className="w-10 h-10 flex items-center justify-center rounded-[4px] border border-[#DCD3C4] bg-[#F5F0E6] hover:bg-[#8F3F22] hover:text-[#F5F0E6] transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleNextReview}
                  aria-label={lang === 'id' ? 'Ulasan berikutnya' : 'Next review'}
                  className="w-10 h-10 flex items-center justify-center rounded-[4px] border border-[#DCD3C4] bg-[#F5F0E6] hover:bg-[#8F3F22] hover:text-[#F5F0E6] transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
              {reviews.map((rev, idx) => {
                const isHighlighted = idx === activeReviewIndex;
                return (
                  <article
                    key={rev.id}
                    onClick={() => setActiveReviewIndex(idx)}
                    className={`p-6 sm:p-8 bg-[#F5F0E6] border rounded-[4px] flex flex-col justify-between transition-colors cursor-pointer ${
                      isHighlighted
                        ? 'border-[#8F3F22]'
                        : 'border-[#DCD3C4] hover:border-[#2B2520]/40'
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div
                          role="img"
                          aria-label={`${rev.rating} / 5`}
                          className="flex items-center gap-1 text-[#8F3F22]"
                        >
                          {[...Array(5)].map((_, i) => (
                            <Star
                              key={i}
                              className={`w-3.5 h-3.5 ${
                                i < Math.round(rev.rating)
                                  ? 'fill-[#8F3F22] text-[#8F3F22]'
                                  : 'text-[#C8BDAE]'
                              }`}
                            />
                          ))}
                        </div>
                        <span className="text-xs text-[#574D44]">
                          {rev.relativePublishTimeDescription
                            ? `${rev.relativePublishTimeDescription} · Google Maps`
                            : 'Google Maps Review'}
                        </span>
                      </div>

                      <blockquote className="mt-4 font-serif text-lg sm:text-xl text-[#2B2520] leading-[1.55]">
                        {rev.text
                          ? `“${rev.text}”`
                          : lang === 'id'
                          ? `Memberikan rating ${rev.rating} bintang untuk kunjungan ke Nur Art Shop di Google Maps.`
                          : `Left a ${rev.rating}-star rating for visiting Nur Art Shop on Google Maps.`}
                      </blockquote>
                    </div>

                    <div className="mt-6 pt-4 border-t border-[#DCD3C4] flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-3 min-w-0">
                        <ReviewerAvatar
                          name={rev.authorName}
                          photoUri={rev.authorPhotoUri}
                          accentClass={idx % 2 === 0 ? 'bg-[#1C4B52]' : 'bg-[#8F3F22]'}
                        />
                        <div className="min-w-0">
                          {rev.authorUri ? (
                            <a
                              href={rev.authorUri}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="font-semibold text-sm text-[#2B2520] hover:text-[#8F3F22] hover:underline underline-offset-2 block truncate"
                            >
                              {rev.authorName}
                            </a>
                          ) : (
                            <p className="font-semibold text-sm text-[#2B2520] truncate">
                              {rev.authorName}
                            </p>
                          )}
                          <p className="text-[#574D44] mt-0.5">
                            {lang === 'id' ? 'Kontributor Google Maps' : 'Google Maps Reviewer'}
                          </p>
                        </div>
                      </div>
                      {rev.authorUri && (
                        <a
                          href={rev.authorUri}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="text-[#1C4B52] hover:text-[#8F3F22] font-medium shrink-0 inline-flex items-center gap-1"
                        >
                          <span>{lang === 'id' ? 'Profil Maps' : 'Maps Profile'}</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}

        {(status === 'error' || (status === 'loaded' && reviews.length === 0)) && (
          <div className="mt-10 p-8 bg-[#F5F0E6] border border-[#DCD3C4] rounded-[4px] text-center max-w-2xl mx-auto">
            <p className="font-serif text-xl text-[#2B2520]">
              {lang === 'id'
                ? 'Baca ulasan asli pengunjung secara langsung di profil Google Maps Nur Art Shop.'
                : 'Read verified visitor reviews directly on the Nur Art Shop Google Maps profile.'}
            </p>
            <p className="text-xs text-[#574D44] mt-2">
              {lang === 'id'
                ? 'Ulasan langsung Google Maps saat ini belum dapat dimuat di halaman ini.'
                : 'Live Google Maps reviews could not be loaded right now.'}
            </p>
            {status === 'error' && GOOGLE_MAPS_API_KEY && (
              <button
                type="button"
                onClick={handleRetry}
                className="mt-5 px-5 py-2.5 border border-[#DCD3C4] bg-[#EAE3D5] hover:bg-[#8F3F22] hover:text-[#F5F0E6] text-[#2B2520] text-xs font-semibold uppercase tracking-wider rounded-[4px] transition-colors cursor-pointer"
              >
                {lang === 'id' ? 'Coba Muat Ulang Ulasan' : 'Retry Loading Reviews'}
              </button>
            )}
          </div>
        )}

        <div className="mt-10 flex flex-col items-center gap-3">
          <a
            href={mapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-7 py-3.5 border border-[#1C4B52] text-[#1C4B52] hover:bg-[#1C4B52] hover:text-[#F5F0E6] text-sm font-medium rounded-[4px] transition-colors whitespace-nowrap shrink-0 min-h-[48px]"
          >
            <span>{UI_COPY.reviews.viewAllMapsBtn[lang]}</span>
            <ArrowUpRight className="w-4 h-4 shrink-0" />
          </a>
          <p className="text-[11px] text-[#574D44]">
            {lang === 'id'
              ? 'Ulasan ditampilkan langsung dari Google Maps (Places API) · Powered by Google'
              : 'Live reviews sourced from Google Maps (Places API) · Powered by Google'}
          </p>
        </div>
      </div>
    </section>
  );
};
