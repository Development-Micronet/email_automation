import { createContext, useCallback, useContext, useRef, useState } from "react"
import { useGSAP } from "@gsap/react"
import { gsap } from "gsap"
import { createPortal } from "react-dom"

const SendOffContext = createContext<{ play: () => void; cancel: () => void } | null>(null)

/** The envelope closing and leaving. Decoration only: sending never waits for it. */
function Flight({ onDone }: { onDone: () => void }) {
  const root = useRef<HTMLDivElement>(null)

  useGSAP(
    () => {
      gsap
        .timeline({ onComplete: onDone })
        .from(".envelope", { y: 60, autoAlpha: 0, duration: 0.25, ease: "power2.out" })
        .fromTo(
          ".letter",
          { yPercent: -85 },
          { yPercent: 0, duration: 0.45, ease: "power2.inOut" }
        )
        .fromTo(
          ".flap",
          { rotateX: 180 },
          { rotateX: 0, duration: 0.3, ease: "power2.in" }
        )
        .to(".envelope", { scale: 0.92, duration: 0.12, ease: "power1.out" })
        .to(".envelope", {
          x: () => window.innerWidth * 0.62,
          y: () => -window.innerHeight * 0.72,
          rotate: 14,
          scale: 0.35,
          duration: 0.7,
          ease: "power2.in",
        })
    },
    { scope: root }
  )

  return (
    <div
      ref={root}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[70] grid place-items-center overflow-hidden"
    >
      <div className="envelope relative h-48 w-80 perspective-distant">
        <div className="absolute inset-0 rounded-sm bg-[#dbe5f3] shadow-float" />
        <div className="letter absolute inset-x-4 top-3 bottom-4 space-y-2 bg-white p-4 shadow-paper">
          <div className="h-2 w-1/3 rounded bg-secondary" />
          <div className="h-2 rounded bg-secondary" />
          <div className="h-2 w-5/6 rounded bg-secondary" />
        </div>
        <div className="airmail-edge absolute inset-0 bg-white bg-clip-padding [clip-path:polygon(0_0,50%_58%,100%_0,100%_100%,0_100%)]" />
        <div className="flap absolute inset-x-0 top-0 h-[60%] origin-top bg-[#eef3fa] [clip-path:polygon(0_0,100%_0,50%_100%)]" />
      </div>
    </div>
  )
}

export function SendOffProvider({ children }: { children: React.ReactNode }) {
  const [flight, setFlight] = useState(0)
  const [flying, setFlying] = useState(false)

  const cancel = useCallback(() => setFlying(false), [])
  const play = useCallback(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    setFlight((count) => count + 1)
    setFlying(true)
  }, [])
  const [value] = useState({ play, cancel })

  return (
    <SendOffContext value={value}>
      {children}
      {flying &&
        createPortal(<Flight key={flight} onDone={cancel} />, document.body)}
    </SendOffContext>
  )
}

export function useSendOff() {
  const sendOff = useContext(SendOffContext)
  if (!sendOff) throw new Error("useSendOff needs a SendOffProvider")
  return sendOff
}
