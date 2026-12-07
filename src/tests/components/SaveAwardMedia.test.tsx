import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveAwardMedia } from "@/components/awards/SaveAwardMedia";

describe("saving an award to Photos", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it.each([["image/png","award.png"],["video/mp4","highlight.mp4"]])("hands the %s file to the native share sheet on tap", (type, filename) => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { canShare: () => true, share });
    render(<SaveAwardMedia blob={new Blob(["award"],{type})} url="blob:award" filename={filename} />);
    fireEvent.click(screen.getByRole("button", {name:"Save to Photos"}));
    const file = share.mock.calls[0][0].files[0];
    expect(file).toBeInstanceOf(File);
    expect([file.name,file.type,file.size]).toEqual([filename,type,5]);
  });
  it("keeps the original file downloadable when native sharing is unavailable", () => {
    render(<SaveAwardMedia blob={new Blob(["clip"],{type:"video/mp4"})} url="blob:clip" filename="clip.mp4" />);
    expect(screen.getByRole("link",{name:"Download MP4"})).toHaveAttribute("download","clip.mp4");
  });
});
