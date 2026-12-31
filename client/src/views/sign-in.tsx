import { useRef, useState } from "react"
import { useGSAP } from "@gsap/react"
import { useMutation } from "@tanstack/react-query"
import { gsap } from "gsap"

import { Brand } from "@/components/brand"
import { PasswordInput } from "@/components/password-input"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { api, errorMessage } from "@/lib/api"
import type { User } from "@/lib/types"

function FormError({ error }: { error: unknown }) {
  if (!error) return null
  return (
    <p role="alert" className="rounded-lg bg-destructive-wash px-3.5 py-2.5 text-destructive">
      {errorMessage(error)}
    </p>
  )
}

function LoginForm({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [remember, setRemember] = useState(false)
  const login = useMutation({
    mutationFn: api.session.login,
    onSuccess: ({ user }) => onSignedIn(user),
    meta: { inlineError: true },
  })
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        login.mutate({ email, password, remember })
      }}
    >
      <FieldGroup className="gap-5">
        <Field>
          <FieldLabel htmlFor="login-email">Email</FieldLabel>
          <Input
            id="login-email"
            type="email"
            autoComplete="username"
            required
            autoFocus
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="login-password">Password</FieldLabel>
          <PasswordInput
            id="login-password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Field orientation="horizontal">
          <Checkbox
            id="login-remember"
            checked={remember}
            onCheckedChange={(checked) => setRemember(checked === true)}
          />
          <FieldLabel htmlFor="login-remember" className="font-normal">
            Keep me signed in on this computer
          </FieldLabel>
        </Field>
        <FormError error={login.error} />
        <Button type="submit" size="lg" disabled={login.isPending}>
          {login.isPending && <Spinner />}
          Sign in
        </Button>
        <FieldDescription>
          Forgot your password? Ask your administrator to reset it.
        </FieldDescription>
      </FieldGroup>
    </form>
  )
}

function SetupForm({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const setup = useMutation({
    mutationFn: api.session.setup,
    onSuccess: ({ user }) => onSignedIn(user),
    meta: { inlineError: true },
  })
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setup.mutate({ name, email, password })
      }}
    >
      <FieldGroup className="gap-5">
        <Field>
          <FieldLabel htmlFor="setup-name">Your name</FieldLabel>
          <Input
            id="setup-name"
            autoComplete="name"
            required
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="setup-email">Your email, used to sign in</FieldLabel>
          <Input
            id="setup-email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="setup-password">Choose a password</FieldLabel>
          <PasswordInput
            id="setup-password"
            autoComplete="new-password"
            required
            minLength={8}
            aria-describedby="setup-password-hint"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <FieldDescription id="setup-password-hint">
            At least 8 characters, with a letter and a number.
          </FieldDescription>
        </Field>
        <FormError error={setup.error} />
        <Button type="submit" size="lg" disabled={setup.isPending}>
          {setup.isPending && <Spinner />}
          Create account
        </Button>
      </FieldGroup>
    </form>
  )
}

export function SignIn({
  setup,
  notice,
  onSignedIn,
}: {
  setup: boolean
  notice?: string
  onSignedIn: (user: User) => void
}) {
  const root = useRef<HTMLElement>(null)

  // The letter comes out of its envelope. Skipped when someone is only signing back in.
  useGSAP(
    () => {
      if (notice) return
      gsap.matchMedia().add("(prefers-reduced-motion: no-preference)", () => {
        gsap
          .timeline()
          .fromTo(".flap", { rotateX: 180 }, { rotateX: 0, duration: 0.5, ease: "power2.inOut" })
          .from(".letter", { yPercent: 88, duration: 0.9, ease: "power3.out" }, 0.35)
      })
    },
    { scope: root }
  )

  return (
    <main
      ref={root}
      className="grid min-h-svh place-items-center overflow-x-clip bg-rail px-4 py-10"
    >
      <title>Sign in | MailPulse</title>
      <div className="relative w-full max-w-[31rem] overflow-clip pt-2 perspective-distant">
        {/* The open flap and the inside of the envelope, behind the letter */}
        <div
          aria-hidden
          className="flap absolute inset-x-0 bottom-52 h-32 origin-bottom bg-[#c9d8ec] [clip-path:polygon(50%_0,100%_100%,0_100%)]"
        />
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-52 bg-[#b9cbe4]" />

        <div className="letter relative mx-5 bg-background px-6 pt-8 pb-28 shadow-float sm:mx-8 sm:px-9">
          <Brand className="mb-7" />
          <h1 className="text-xl font-semibold">
            {setup ? "Set up your account" : "Sign in"}
          </h1>
          <p className="mt-1 mb-6 text-muted-foreground" role={notice ? "status" : undefined}>
            {notice ??
              (setup
                ? "You’ll be the administrator. You can add teammates later."
                : "See who opened and replied to your emails.")}
          </p>
          {setup ? (
            <SetupForm onSignedIn={onSignedIn} />
          ) : (
            <LoginForm onSignedIn={onSignedIn} />
          )}
        </div>

        {/* The front pocket, over the foot of the letter */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-20">
          <div className="airmail-edge size-full bg-background" />
        </div>
      </div>
    </main>
  )
}
