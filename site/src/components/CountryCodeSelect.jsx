import { useEffect, useMemo, useRef, useState } from 'react'
import { COUNTRY_CALLING_CODES } from '../lib/countryCallingCodes'

const flagAssets = import.meta.glob('../../node_modules/flag-icons/flags/4x3/{af,al,dz,ad,ao,ar,am,au,at,az,bh,bd,by,be,bz,bj,bt,bo,ba,bw,br,bn,bg,bf,bi,kh,cm,ca,cf,td,cl,cn,co,km,cg,cd,cr,hr,cu,cy,cz,dk,dj,ec,eg,sv,gq,er,ee,et,fj,fi,fr,ga,gm,ge,de,gh,gr,gt,gn,gw,gy,ht,hn,hk,hu,is,in,id,ir,iq,ie,il,it,ci,jp,jo,kz,ke,ki,kp,kr,kw,kg,la,lv,lb,ls,lr,ly,li,lt,lu,mo,mk,mg,mw,my,mv,ml,mt,mh,mr,mu,mx,fm,md,mc,mn,me,ma,mz,mm,na,np,nl,nz,ni,ne,ng,no,om,pk,pw,ps,pa,pg,py,pe,ph,pl,pt,qa,ro,ru,rw,sa,sn,rs,sc,sl,sg,sk,si,sb,so,za,ss,es,lk,sd,sr,sz,se,ch,sy,tw,tj,tz,th,tg,to,tn,tr,tm,tv,ug,ua,ae,gb,us,uy,uz,vu,va,ve,vn,ye,zm,zw}.svg', {
  eager: true,
  import: 'default',
  query: '?url&no-inline',
})

const regionNames = typeof Intl.DisplayNames === 'function'
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null

const countries = COUNTRY_CALLING_CODES.map(({ country, dialCode }) => ({
  country,
  dialCode,
  name: regionNames?.of(country.toUpperCase()) || country.toUpperCase(),
}))

export default function CountryCodeSelect({ id, label, defaultCountry = 'lk' }) {
  const [selectedCountry, setSelectedCountry] = useState(defaultCountry)
  const [isOpen, setIsOpen] = useState(false)
  const [search, setSearch] = useState('')
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const searchRef = useRef(null)
  const selected = countries.find((country) => country.country === selectedCountry) || countries[0]

  const filteredCountries = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return countries
    return countries.filter(({ country, dialCode, name }) =>
      `${country} ${dialCode} ${name}`.toLowerCase().includes(query),
    )
  }, [search])

  function renderFlag(country) {
    const path = `../../node_modules/flag-icons/flags/4x3/${country}.svg`
    return <img className="country-flag" src={flagAssets[path]} alt="" loading="lazy" decoding="async" />
  }

  useEffect(() => {
    if (isOpen) searchRef.current?.focus()
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return undefined

    function closeOnOutsideClick(event) {
      if (!rootRef.current?.contains(event.target)) setIsOpen(false)
    }

    function closeOnEscape(event) {
      if (event.key === 'Escape') {
        setIsOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('mousedown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [isOpen])

  function chooseCountry(country) {
    setSelectedCountry(country)
    setIsOpen(false)
    setSearch('')
    triggerRef.current?.focus()
  }

  return (
    <div className="country-code-select" ref={rootRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="country-code-trigger"
        aria-label={`${label} country code: ${selected.name} ${selected.dialCode}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={`${id}-options`}
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className="country-code-selected">
          {renderFlag(selected.country)}
          <span>{selected.dialCode}</span>
        </span>
        <span className="country-code-chevron" aria-hidden="true">▾</span>
      </button>
      {isOpen && (
        <div className="country-code-popover">
          <input
            ref={searchRef}
            className="country-code-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search country or code"
            aria-label={`Search ${label} country codes`}
          />
          <div
            id={`${id}-options`}
            className="country-code-options"
            role="listbox"
            aria-label={`${label} country calling codes`}
          >
            {filteredCountries.map((country) => (
              <button
                key={country.country}
                type="button"
                className="country-code-option"
                role="option"
                aria-selected={country.country === selectedCountry}
                onClick={() => chooseCountry(country.country)}
              >
                {renderFlag(country.country)}
                <span className="country-code-name">{country.name}</span>
                <span className="country-code-number">{country.dialCode}</span>
              </button>
            ))}
            {filteredCountries.length === 0 && (
              <p className="country-code-empty">No countries found.</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
