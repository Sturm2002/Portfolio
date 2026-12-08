namespace Studio.Core;

/// <summary>One-slot, sequence-ordered mailbox for high-frequency provisional previews.</summary>
public sealed class PreviewMailbox : IProgress<CamPreview>
{
    private readonly object gate = new();
    private CamPreview? pending;
    private long highestSequence;

    public void Offer(CamPreview preview)
    {
        lock (gate)
        {
            if (preview.Sequence <= highestSequence) return;
            highestSequence = preview.Sequence;
            pending = preview;
        }
    }

    public void Report(CamPreview preview) => Offer(preview);

    public CamPreview? Take()
    {
        lock (gate)
        {
            var result = pending;
            pending = null;
            return result;
        }
    }

    public void Reset()
    {
        lock (gate)
        {
            pending = null;
            highestSequence = 0;
        }
    }
}
