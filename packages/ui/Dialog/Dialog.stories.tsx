import type { Meta, StoryObj } from '@storybook/react-vite'

import { inOwnFrame } from '../.storybook/own-frame'
import { Button } from '../Button'
import { Field } from '../Field'
import { Input } from '../Input'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './Dialog'

const meta = {
  title: 'Components/Dialog',
  component: Dialog,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof Dialog>

export default meta
type Story = StoryObj<typeof meta>

const RenameAccount = () => (
  <DialogContent>
    <DialogHeader>
      <DialogTitle>Rename account</DialogTitle>
      <DialogDescription>Only you see this name.</DialogDescription>
    </DialogHeader>
    <DialogBody>
      <Field label="Account name">
        <Input defaultValue="Everyday checking" />
      </Field>
    </DialogBody>
    <DialogFooter>
      <DialogClose asChild>
        <Button variant="ghost">Cancel</Button>
      </DialogClose>
      <Button>Save</Button>
    </DialogFooter>
  </DialogContent>
)

export const Default: Story = {
  render: () => (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Rename account</Button>
      </DialogTrigger>
      <RenameAccount />
    </Dialog>
  ),
}

/** Open on load, as it looks on screen. */
export const Open: Story = {
  parameters: {
    layout: 'fullscreen',
    docs: inOwnFrame('32rem'),
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  render: () => (
    <div className="min-h-[32rem]">
      <Dialog defaultOpen>
        <RenameAccount />
      </Dialog>
    </div>
  ),
}

export const Large: Story = {
  parameters: { layout: 'fullscreen', docs: inOwnFrame('36rem') },
  render: () => (
    <div className="min-h-[36rem]">
      <Dialog defaultOpen>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Account agreement</DialogTitle>
            <DialogDescription>Version 3, effective 1 May.</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3 text-body-sm text-fg-muted">
            {Array.from({ length: 6 }, (_, i) => (
              <p key={i}>
                Section {i + 1}. Plain-language terms go here, one idea per
                paragraph, so people can find what applies to them.
              </p>
            ))}
          </DialogBody>
          <DialogFooter>
            <Button>I agree</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  ),
}
